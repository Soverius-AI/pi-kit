import { Inject, Injectable } from '@nestjs/common';
import type {
  RunnerEnrollmentInput,
  RunnerGroupInput,
  RunnerJobInput,
  RunnerReliability,
} from '@pi-kit/remote-protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { CloudDatabase, type CloudReader } from '../database/cloud-database';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { TeamAccess } from '../teams/team-access.service';
import { TeamAudit } from '../teams/team-audit.service';
import { UsageLedger } from '../usage/usage-ledger';
import { GitHubPublisher } from './github-publisher';
import { RunnerFacts, type AttemptFactRow, type JobFactRow } from './runner-facts';
import { RunnerJobRules } from './runner-job-rules';
import { RunnerMachineRepository } from './runner-machine.repository';
import { RunnerQueueRepository } from './runner-queue.repository';
import { RunnerReportRepository, type RunnerJobFilter } from './runner-report.repository';

export type RunnerRole = 'read' | 'operator' | 'owner';

@Injectable()
export class RunnersService {
  constructor(
    @Inject(RunnerMachineRepository) private readonly machines: RunnerMachineRepository,
    @Inject(RunnerQueueRepository) private readonly jobs: RunnerQueueRepository,
    @Inject(RunnerReportRepository) private readonly reports: RunnerReportRepository,
    @Inject(UsageLedger) private readonly usage: UsageLedger,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(GitHubPublisher) private readonly publisher: GitHubPublisher,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  async actor(team: string, auth: CloudCredentials, role: RunnerRole = 'read'): Promise<string> {
    const { subject } = this.principal.account(auth, role !== 'read');
    const membership = await this.access.membership(team, subject);
    if (
      !membership ||
      (role === 'owner' && membership.role !== 'owner') ||
      (role === 'operator' && membership.role === 'viewer')
    )
      throw CloudProblem.forbidden('runner.role-insufficient');
    return subject;
  }

  async dashboard(team: string) {
    await this.jobs.reapTeam(team);
    const [groups, machines, jobs] = await Promise.all([
      this.machines.groups(team),
      this.machines.machines(team),
      this.reports.recentJobs(team),
    ]);
    return {
      groups,
      runners: machines.map((runner) => ({ ...runner, lastSeen: runner.lastSeen?.toISOString() ?? null })),
      jobs: jobs.map((job) => RunnerJobRules.view(job)),
    };
  }

  async createGroup(team: string, actor: string, input: RunnerGroupInput) {
    return this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, actor);
      const id = randomUUID();
      if (!(await this.machines.insertGroup(tx, id, team, input)))
        throw CloudProblem.conflict('runner.group-name-taken', 'This team already has a runner group with that name.');
      await this.audit.record(team, actor, 'runner.group.created', id, tx);
      return { id };
    });
  }

  async grant(team: string, actor: string, group: string, input: RunnerEnrollmentInput) {
    return this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, actor);
      if ((await this.group(tx, team, group)).mode !== 'machine')
        throw CloudProblem.conflict('runner.group-not-machine', 'Use Kubernetes pool setup for this group.');
      const token = this.secret();
      const expiresAt = await this.machines.issueEnrollment(tx, group, Digest.sha256(token), input);
      await this.audit.record(team, actor, 'runner.enrollment.issued', group, tx);
      return { token, expiresAt: expiresAt.toISOString() };
    });
  }

  async poolCredentials(team: string, actor: string, group: string) {
    return this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, actor);
      if ((await this.group(tx, team, group)).mode !== 'kubernetes')
        throw CloudProblem.conflict('runner.group-not-kubernetes', 'This group is for machines.');
      const bootstrap = this.secret();
      const metrics = this.secret();
      await this.machines.rotatePoolCredentials(tx, group, Digest.sha256(bootstrap), Digest.sha256(metrics));
      await this.audit.record(team, actor, 'runner.pool.credentials.rotated', group, tx);
      return { bootstrap, metrics };
    });
  }

  async control(team: string, actor: string, id: string, action: 'drain' | 'resume' | 'revoke'): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, actor);
      if (!(await this.machines.control(tx, team, id, action)))
        throw CloudProblem.notFound('runner.not-found', 'Runner not found.');
      if (action === 'revoke') {
        await this.jobs.expireLeases(tx, id);
        await this.jobs.reap(tx, team);
      }
      await this.audit.record(team, actor, `runner.${action}`, id, tx);
    });
  }

  async enqueue(team: string, actor: string, spec: RunnerJobInput) {
    return this.database.transaction(async (tx) => {
      const group = await this.group(tx, team, spec.groupId);
      const admission = RunnerJobRules.admission(group, spec);
      if (admission === 'outside-group')
        throw CloudProblem.conflict('runner.repository-outside-group', 'This repository is outside the runner group.');
      if (admission === 'labels-unsupported')
        throw CloudProblem.conflict('runner.job-labels-unsupported', 'Select a Kubernetes group without extra labels.');
      const id = randomUUID();
      if (await this.jobs.insertJob(tx, id, group.id, actor, spec)) {
        await this.audit.record(team, actor, 'runner.job.queued', id, tx);
        return { id };
      }
      const previous = await this.jobs.sameRequest(tx, group.id, actor, spec);
      if (!previous) throw CloudProblem.conflict('runner.request-reused', 'This request has already been used.');
      return previous;
    });
  }

  async detail(team: string, id: string) {
    await this.jobs.reapTeam(team);
    const job = await this.database.query((db) => this.job(db, team, id));
    const rows = await this.database.query((db) => this.attemptFacts(db, team, [job.id]));
    const facts: JobFactRow = {
      id: job.id,
      state: job.state,
      attempt: job.attempt,
      createdAt: job.createdAt,
      approvedAt: job.approvedAt ?? null,
      approvedBy: job.approvedBy ?? null,
      pullRequest: job.pullRequest,
      check: job.result?.check ?? null,
    };
    const finished = rows.at(-1)?.state === 'running' ? null : (rows.at(-1)?.finishedAt ?? null);
    return {
      ...RunnerJobRules.view(job),
      instruction: job.spec.instruction,
      result: job.result,
      attempts: rows.map((row) => RunnerFacts.attempt(row, facts)),
      outcomes: RunnerFacts.outcomes(facts, rows.at(-1)),
      timing: {
        queuedAt: job.createdAt.toISOString(),
        firstClaimedAt: rows.find((row) => row.attempt === 1)?.claimedAt?.toISOString() ?? null,
        finishedAt: finished?.toISOString() ?? null,
        approvedAt: job.approvedAt?.toISOString() ?? null,
      },
    };
  }

  async cancel(team: string, actor: string, id: string): Promise<void> {
    await this.database.transaction(async (tx) => {
      const job = await this.job(tx, team, id);
      await this.machines.lockGroup(tx, job.groupId);
      if (!(await this.jobs.cancel(tx, job.id)))
        throw CloudProblem.conflict('runner.job-ended', 'This job has already ended.');
      await this.audit.record(team, actor, 'runner.job.cancelled', id, tx);
    });
  }

  async publish(team: string, actor: string, id: string): Promise<{ url: string }> {
    const publication = await this.startPublish(team, actor, id);
    if (publication.existing !== undefined) return { url: publication.existing };
    let url: string;
    try {
      url = await this.publisher.publish(team, id, publication.spec, publication.diff);
    } catch (error) {
      await this.finishPublish(team, actor, id, publication.claim);
      throw error;
    }
    await this.finishPublish(team, actor, id, publication.claim, url);
    return { url };
  }

  private async startPublish(team: string, actor: string, id: string) {
    return this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, actor);
      const job = await this.job(tx, team, id);
      const publication = RunnerJobRules.publication({
        state: job.state,
        pullRequest: job.pullRequest,
        diff: job.result?.diff,
      });
      if (publication === 'not-publishable')
        throw CloudProblem.conflict('runner.job-not-publishable', 'This job has no successful changes to publish.');
      if ('existing' in publication) return { existing: publication.existing } as const;
      const claim = randomUUID();
      if (!(await this.jobs.claimPublication(tx, id, claim, actor)))
        throw CloudProblem.conflict('runner.job-publishing', 'This job is already being published.');
      await this.audit.record(team, actor, 'runner.job.publish.approved', id, tx);
      return { spec: job.spec, diff: publication.diff, claim } as const;
    });
  }

  private async finishPublish(team: string, actor: string, id: string, claim: string, url?: string): Promise<void> {
    await this.database.transaction(async (tx) => {
      if (!(await this.jobs.releasePublication(tx, id, claim, url)))
        throw CloudProblem.conflict('runner.publish-claim-expired', 'Publication ownership expired.');
      await this.audit.record(team, actor, url ? 'runner.job.published' : 'runner.job.publish.failed', id, tx);
    });
  }

  runningAttempts(db: CloudReader, team: string): Promise<{ jobId: string; attempt: number }[]> {
    return this.reports.runningAttempts(db, team);
  }

  async reliability(db: CloudReader, team: string, filter: RunnerJobFilter): Promise<RunnerReliability> {
    const rows = await this.reports.jobFacts(db, team, { ...filter, limit: filter.limit + 1 });
    const jobs = rows.slice(0, filter.limit);
    const attempts = await this.attemptFacts(
      db,
      team,
      jobs.map(({ id }) => id),
    );
    return { ...RunnerFacts.reliability(jobs, attempts), truncated: rows.length > filter.limit };
  }

  private async attemptFacts(db: CloudReader, team: string, jobIds: string[]): Promise<AttemptFactRow[]> {
    const [attempts, usage] = await Promise.all([
      this.reports.attempts(db, team, jobIds),
      this.usage.attemptUsage(db, team, jobIds),
    ]);
    const measured = new Map(usage.map((row) => [`${row.jobId}/${row.attempt}`, row]));
    return attempts.map((attempt) => {
      const tracked = measured.get(`${attempt.jobId}/${attempt.attempt}`);
      return {
        ...attempt,
        tracked: !!tracked,
        reportStatus: tracked?.reportStatus ?? null,
        requests: tracked?.requests ?? 0,
        input: tracked?.input ?? 0,
        output: tracked?.output ?? 0,
        cacheRead: tracked?.cacheRead ?? 0,
        cacheWrite: tracked?.cacheWrite ?? 0,
        estimatedUsd: tracked?.estimatedUsd ?? 0,
        estimatedLines: tracked?.estimatedLines ?? 0,
        zeroLines: tracked?.zeroLines ?? 0,
        unknownLines: tracked?.unknownLines ?? 0,
      };
    });
  }

  private async group(db: CloudReader, team: string, id: string) {
    const group = await this.machines.group(db, team, id);
    if (!group) throw CloudProblem.notFound('runner.group-not-found', 'Runner group not found.');
    return group;
  }

  private async job(db: CloudReader, team: string, id: string) {
    const job = await this.jobs.job(db, team, id);
    if (!job) throw CloudProblem.notFound('runner.job-not-found', 'Runner job not found.');
    return job;
  }

  private secret(): string {
    return randomBytes(32).toString('base64url');
  }
}
