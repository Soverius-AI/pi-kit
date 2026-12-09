import type { RunnerCompletionInput, RunnerJobInput, RunnerRegistrationInput } from '@pi-kit/remote-protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import type { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import type { CloudCredentials } from '../identity/cloud-credentials';
import type { RemotePrincipalService } from '../identity/remote-principal.service';
import { TeamsFixture } from '../teams/teams.fixture';
import { UsageLedger } from '../usage/usage-ledger';
import { UsageLedgerRepository } from '../usage/usage-ledger.repository';
import type { GitHubPublisher } from './github-publisher';
import { RunnerAgentService } from './runner-agent.service';
import { RunnerMachineRepository } from './runner-machine.repository';
import { RunnerQueueRepository } from './runner-queue.repository';
import { RunnerReportRepository } from './runner-report.repository';
import { RunnersService } from './runners.service';

export class RunnersFixture {
  static readonly REPOSITORY = 'https://git.example.test/soverius/app';
  static readonly CAPABLE = { skillInstalls: true };
  static readonly POLICY = { requiredSkills: ['review'], keys: { openai: 'key' } };

  readonly publish = vi.fn<GitHubPublisher['publish']>();
  readonly account = vi.fn(({ cookies }: CloudCredentials, _write?: boolean) => ({ subject: cookies ?? '' }));
  readonly agent: RunnerAgentService;
  readonly runners: RunnersService;
  team = '';
  group = '';

  constructor(
    readonly fixture: SchemaTestDatabase,
    readonly relay: CloudDatabase,
    readonly teams = new TeamsFixture(
      relay,
      new CloudConfig({ PI_KIT_REMOTE_TEAM_ENCRYPTION_KEY: randomBytes(32).toString('base64url') }),
    ),
    readonly config = new CloudConfig({}),
  ) {
    const machines = new RunnerMachineRepository(relay);
    const jobs = new RunnerQueueRepository(relay);
    const usage = new UsageLedger(new UsageLedgerRepository(relay), relay);
    this.agent = new RunnerAgentService(machines, jobs, usage, teams.audit, teams.policies, relay, config);
    this.runners = new RunnersService(
      machines,
      jobs,
      new RunnerReportRepository(relay),
      usage,
      teams.audit,
      teams.access,
      { account: this.account } as unknown as RemotePrincipalService,
      { publish: this.publish } as unknown as GitHubPublisher,
      relay,
    );
  }

  static async open(): Promise<RunnersFixture> {
    const fixture = await SchemaTestDatabase.migrated();
    return new RunnersFixture(fixture, await fixture.relay());
  }

  async reset(): Promise<{ team: string; group: string }> {
    this.publish.mockReset();
    await this.fixture.seed`truncate remote_team cascade`;
    this.team = await this.fixture.team('Team', {
      'owner-a': 'owner',
      'operator-b': 'operator',
      'viewer-c': 'viewer',
    });
    const { requiredSkills, keys } = RunnersFixture.POLICY;
    await this.fixture.seed`update remote_team set required_skills=${requiredSkills} where id=${this.team}`;
    for (const [provider, key] of Object.entries(keys)) {
      const sealed = this.teams.vault.require('team.vault-unconfigured', 'vault').seal(this.team, provider, key);
      await this.fixture.seed`insert into remote_team_key (team_id, provider, encrypted)
        values (${this.team}, ${provider}, ${sealed})`;
    }
    const group = await this.runners.createGroup(this.team, 'owner-a', {
      name: 'Machines',
      mode: 'machine',
      repositories: [RunnersFixture.REPOSITORY],
      concurrency: 2,
    });
    this.group = group.id;
    return { team: this.team, group: this.group };
  }

  registration(platform = 'linux', arch = 'x64'): RunnerRegistrationInput {
    return {
      installation: randomUUID(),
      name: 'pool-runner',
      platform,
      arch,
      version: '1.2.3',
      credential: randomBytes(32).toString('base64url'),
    } as RunnerRegistrationInput;
  }

  async machine(name = 'builder', labels: string[] = [], group = this.group) {
    const grant = await this.runners.grant(this.team, 'owner-a', group, {
      name,
      platform: 'linux',
      arch: 'x64',
      labels,
    });
    const input = this.registration();
    const runner = await this.agent.enroll(grant.token, input);
    return { ...runner, token: grant.token, input };
  }

  claim(runner: { input: RunnerRegistrationInput }) {
    return this.agent.claim(runner.input.credential, RunnersFixture.CAPABLE);
  }

  spec(overrides: Partial<RunnerJobInput> = {}): RunnerJobInput {
    return {
      groupId: this.group,
      repository: RunnersFixture.REPOSITORY,
      commit: 'a'.repeat(40),
      branch: 'main',
      title: 'Fix it',
      labels: [],
      instruction: 'Do the work.',
      requestId: randomUUID(),
      ...overrides,
    };
  }

  completion(attempt: number, status: 'succeeded' | 'failed' = 'succeeded', measured = true): RunnerCompletionInput {
    const usage = {
      lines: [
        {
          provider: 'openai',
          model: 'gpt',
          requests: 2,
          input: 10,
          output: 5,
          cacheRead: 1,
          cacheWrite: 0,
          cost: 0.25,
        },
      ],
    };
    return {
      attempt,
      result: {
        status,
        report: 'Done.',
        diff: 'diff --git a/x b/x',
        check: 'passed',
        logs: [],
        ...(measured ? { usage } : {}),
      },
    };
  }

  audit() {
    return this.fixture.seed<{ actor: string; action: string; target: string }[]>`
      select actor, action, target from remote_team_audit where team_id=${this.team} order by id`;
  }

  async actions(): Promise<string[]> {
    return (await this.audit()).map(({ action }) => action);
  }

  async job(id: string) {
    const [job] = await this.fixture.seed<
      { state: string; attempt: number; result: unknown; pullRequest: string | null }[]
    >`select state, attempt, result, pull_request as "pullRequest" from remote_runner_job where id=${id}`;
    return job;
  }

  attempts(id: string) {
    return this.fixture.seed<
      { number: number; state: string; finished: boolean; leaseMs: number; deadlineMs: number }[]
    >`select number, state, finished_at is not null as finished,
        round(extract(epoch from lease_until - now()) * 1000)::int as "leaseMs",
        round(extract(epoch from deadline - now()) * 1000)::int as "deadlineMs"
      from remote_runner_attempt where job_id=${id} order by number`;
  }

  loseLease(id: string) {
    return this.fixture.seed`update remote_runner_attempt set lease_until = now() - interval '1 second'
      where job_id=${id} and state='running'`;
  }
}
