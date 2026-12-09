import { Inject, Injectable } from '@nestjs/common';
import type { RunnerCompletionInput, RunnerLease, RunnerRegistrationInput } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { CloudConfig } from '../app/cloud-config';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { TeamAudit } from '../teams/team-audit.service';
import { TeamPolicyService } from '../teams/team-policy.service';
import { UsageLedger } from '../usage/usage-ledger';
import { RunnerJobRules } from './runner-job-rules';
import { RunnerMachineRepository } from './runner-machine.repository';
import { RunnerQueueRepository } from './runner-queue.repository';

@Injectable()
export class RunnerAgentService {
  private readonly leaseMs: number;

  constructor(
    @Inject(RunnerMachineRepository) private readonly machines: RunnerMachineRepository,
    @Inject(RunnerQueueRepository) private readonly jobs: RunnerQueueRepository,
    @Inject(UsageLedger) private readonly usage: UsageLedger,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(TeamPolicyService) private readonly policies: TeamPolicyService,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
    @Inject(CloudConfig) config: CloudConfig,
  ) {
    this.leaseMs = config.runnerLeaseMs;
  }

  async enroll(token: string, input: RunnerRegistrationInput, pool?: string) {
    return this.database.transaction(async (tx) => {
      const tokenDigest = Digest.sha256(token);
      const [group] = pool
        ? await this.machines.poolEnrollment(tx, pool, tokenDigest, input.name)
        : await this.machines.machineEnrollment(tx, tokenDigest, input);
      if (!group || (pool && input.platform !== 'linux'))
        throw CloudProblem.unauthorized('runner.enrollment-invalid', 'Enrollment credential is invalid or expired.');
      const { credential, installation } = input;
      const digest = Digest.sha256(credential);
      if (group.runnerId) {
        const existing = await this.machines.registered(tx, { id: group.runnerId }, installation, digest);
        if (existing) return { id: existing, credential };
        throw CloudProblem.unauthorized('runner.enrollment-used', 'Enrollment token has already been used.');
      }
      const id = randomUUID();
      const labels = RunnerJobRules.runnerLabels(group.labels, input.platform, input.arch);
      const joined = await this.machines.insertRunner(tx, {
        id,
        groupId: group.id,
        name: group.name,
        labels,
        digest,
        pool: !!pool,
        input,
      });
      if (!joined) {
        const existing = await this.machines.registered(tx, { groupId: group.id }, installation, digest);
        if (pool && existing) return { id: existing, credential };
        throw CloudProblem.conflict(
          'runner.installation-already-joined',
          'This installation has already joined the group.',
        );
      }
      if (!pool) await this.machines.bindEnrollment(tx, tokenDigest, id);
      await this.audit.record(group.teamId, id, 'runner.enrolled', group.id, tx);
      return { id, credential };
    });
  }

  async queue(group: string, token: string) {
    return this.database.transaction(async (tx) => {
      const pool = await this.machines.pool(tx, group, Digest.sha256(token));
      if (!pool) throw CloudProblem.unauthorized('runner.credential-invalid');
      await this.jobs.reap(tx, pool.teamId, group);
      return this.jobs.queueDepth(tx, group, pool.concurrency);
    });
  }

  async claim(token: string, capabilities: { skillInstalls: boolean; provider?: string }) {
    const claim = await this.database.transaction(async (tx) => {
      const runner = await this.authorize(tx, token);
      await this.machines.lockGroup(tx, runner.groupId);
      await this.machines.seen(tx, runner.id);
      await this.jobs.reap(tx, runner.teamId, runner.groupId);
      if (runner.draining) return null;
      const job = await this.jobs.nextJob(tx, runner);
      if (!job) return null;
      const policy = RunnerJobRules.workPolicy(await this.policies.get(runner.teamId, tx), capabilities);
      if (policy === 'skills-unsupported')
        throw CloudProblem.conflict(
          'runner.skills-unsupported',
          'Update this runner to support required team skill installations.',
        );
      if (policy === 'provider-not-approved')
        throw CloudProblem.unprocessable(
          'runner.provider-not-approved',
          'Configure an approved model provider on this runner.',
        );
      const attempt = job.attempt + 1;
      await this.jobs.startAttempt(tx, job.id, attempt, runner.id, this.leaseMs);
      await this.usage.attributeRunnerAttempt(tx, {
        teamId: runner.teamId,
        jobId: job.id,
        attempt,
        actor: job.requester,
        executor: `runner:${runner.name}`,
        project: job.spec.repository,
      });
      await this.audit.record(runner.teamId, runner.id, 'runner.job.claimed', job.id, tx);
      return { id: job.id, attempt, spec: job.spec, policy };
    });
    if (!claim) return null;
    const { repository, commit, branch, title, instruction } = claim.spec;
    return {
      id: claim.id,
      attempt: claim.attempt,
      heartbeatMs: Math.floor(this.leaseMs / 3),
      work: { repository, commit, branch, title, instruction, ...claim.policy },
    };
  }

  async heartbeat(token: string, id: string, attempt: number): Promise<void> {
    return this.database.transaction(async (tx) => {
      const runner = await this.authorize(tx, token);
      if (!(await this.jobs.extendLease(tx, id, attempt, runner.id, this.leaseMs))) throw this.superseded();
      await this.machines.seen(tx, runner.id);
    });
  }

  async complete(token: string, id: string, input: RunnerCompletionInput): Promise<void> {
    return this.database.transaction(async (tx) => {
      const runner = await this.authorize(tx, token);
      const { usage, ...result } = input.result;
      if (!(await this.jobs.finishAttempt(tx, id, input.attempt, runner.id, result.status))) {
        if (await this.jobs.accepted(tx, id, input.attempt, runner.id, result)) return;
        throw this.superseded();
      }
      if (!(await this.jobs.saveResult(tx, id, result))) throw this.superseded();
      if (usage) await this.usage.measureRunnerAttempt(tx, id, input.attempt, usage);
      await this.audit.record(runner.teamId, runner.id, `runner.job.${result.status}`, id, tx);
    });
  }

  async release(token: string, lease?: RunnerLease): Promise<void> {
    return this.database.transaction(async (tx) => {
      const runner = await this.authorize(tx, token);
      const released = await this.jobs.release(tx, runner.id, lease);
      if (!released) {
        if (lease && !(await this.jobs.released(tx, lease.id, lease.attempt, runner.id))) throw this.superseded();
        return;
      }
      await this.usage.releaseRunnerAttempt(tx, released.jobId, released.attempt);
      await this.audit.record(runner.teamId, runner.id, 'runner.job.released', released.jobId, tx);
      if (RunnerJobRules.afterRelease(await this.jobs.releaseOutlook(tx, released.jobId)) === 'queued') return;
      await this.jobs.failUnreadable(tx, released.jobId);
      await this.audit.record(runner.teamId, runner.id, 'runner.job.unreadable', released.jobId, tx);
    });
  }

  private async authorize(tx: CloudTransaction, token: string) {
    const runner = await this.machines.authorize(tx, Digest.sha256(token));
    if (!runner) throw CloudProblem.unauthorized('runner.credential-invalid');
    return runner;
  }

  private superseded() {
    return CloudProblem.conflict('runner.attempt-superseded', 'This attempt no longer owns the job.');
  }
}
