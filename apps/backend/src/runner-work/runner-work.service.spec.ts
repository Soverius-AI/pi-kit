import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RUNNER_PATCH_MAX_BYTES, RunnerResult, type RemoteSkillInstall } from '@pi-kit/remote-protocol';
import type { CloudRunPolicy } from '../cloud-host/cloud-run-policy';
import type { CloudSkills } from '../cloud-host/cloud-skills.service';
import type { PiSessionService } from '../pi/pi-session.service';
import type { TrustService } from '../pi/trust.service';
import type { RoomWorkerRunner, WorkerJob, WorkerOutcome } from '../rooms/room-worker-runner';
import type { ThreadsService } from '../threads/threads.service';
import { type RunnerWork, RunnerWorkService } from './runner-work.service';

class Job {
  static readonly key = 'sk-team-0123456789abcdef';
  static readonly install: RemoteSkillInstall = {
    name: 'review',
    source: 'https://github.com/soverius/review.git',
    commit: 'a'.repeat(40),
  };

  readonly project = realpathSync(mkdtempSync(join(tmpdir(), 'pikit-runner-work-')));
  readonly commit: string;
  readonly trusted: [string, string][] = [];
  readonly aborted: string[] = [];
  readonly policies: unknown[] = [];
  readonly jobs: WorkerJob[] = [];
  readonly cancel = new AbortController();
  installable = true;
  change: ((folder: string) => void) | undefined = (folder) => writeFileSync(join(folder, 'fix.txt'), 'fixed\n');
  outcome: Partial<WorkerOutcome> = {};
  usage = '';
  readonly service: RunnerWorkService;

  constructor() {
    Job.git(this.project, 'init', '--quiet');
    writeFileSync(join(this.project, 'README.md'), 'project\n');
    this.commit = this.save('Fixture');
    this.service = new RunnerWorkService(
      { runnerWorkspace: this.project },
      { run: async (job: WorkerJob) => this.work(job) } as unknown as RoomWorkerRunner,
      {
        decide: async (cwd: string, choice: string) => void this.trusted.push([cwd, choice]),
      } as unknown as TrustService,
      { abort: async (thread: string) => void this.aborted.push(thread) } as unknown as PiSessionService,
      { sessionPathOf: async () => join(this.project, '..', 'missing-session.jsonl') } as unknown as ThreadsService,
      { ensure: async () => this.installable } as unknown as CloudSkills,
      {
        run: (policy: unknown, work: () => unknown) => {
          this.policies.push(policy);
          return work();
        },
      } as unknown as CloudRunPolicy,
    );
  }

  static git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  }

  input(extra: Partial<RunnerWork> = {}): RunnerWork {
    return {
      repository: 'https://github.com/soverius/project.git',
      commit: this.commit,
      branch: 'pi-kit/fix',
      title: 'Fix the build',
      instruction: 'Make the build pass.',
      requiredSkills: [],
      keys: { anthropic: Job.key },
      ...extra,
    } as RunnerWork;
  }

  run(extra: Partial<RunnerWork> = {}) {
    return this.service.execute(this.project, this.input(extra), this.cancel.signal);
  }

  private save(message: string): string {
    Job.git(this.project, 'add', '-A');
    Job.git(
      this.project,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      message,
    );
    return Job.git(this.project, 'rev-parse', 'HEAD');
  }

  private async work(job: WorkerJob): Promise<WorkerOutcome> {
    this.jobs.push(job);
    await job.onThread('thread-1');
    this.change?.(this.project);
    const head = this.change ? this.save('Room task') : this.commit;
    return {
      state: 'submitted',
      folder: this.project,
      branch: null,
      head,
      report: `Fixed it with ${Job.key}.`,
      files: [],
      note: 'The worker finished.',
      ...this.outcome,
    };
  }
}

describe('RunnerWorkService', () => {
  let job: Job;

  beforeEach(() => {
    job = new Job();
  });

  afterEach(() => rmSync(job.project, { recursive: true, force: true }));

  it('is the job-local backend only where the runner names its checkout', () => {
    expect(job.service.project).toBe(job.project);
  });

  it('runs the job unattended under its keys and skills and answers with the patch, the check and a report without credentials', async () => {
    const result = await job.run({ requiredSkills: ['review'], skillInstalls: [Job.install] });
    expect(RunnerResult.parse(result)).toEqual(result);
    expect(result).toMatchObject({
      status: 'succeeded',
      check: 'passed',
      report: 'Fixed it with [redacted].',
      logs: ['Pinned commit verified.', 'Agent finished in a new worktree.', 'Git diff validation passed.'],
    });
    expect(result.diff).toContain('+fixed');
    expect(job.trusted).toEqual([[job.project, 'once']]);
    expect(job.policies).toEqual([
      { requiredSkills: ['review'], skillInstalls: [Job.install], keys: { anthropic: Job.key } },
    ]);
    expect(job.jobs).toEqual([
      expect.objectContaining({
        project: job.project,
        title: 'Fix the build',
        brief: 'Make the build pass.',
        base: job.commit,
        unattended: true,
      }),
    ]);
  });

  it('refuses a checkout that is not at the pinned commit, without trusting or running anything', async () => {
    await expect(job.run({ commit: 'b'.repeat(40) })).resolves.toEqual({
      status: 'failed',
      diff: '',
      check: 'skipped',
      report: 'The checkout does not match the pinned commit.',
      logs: [],
      usage: { lines: [] },
    });
    expect(job.trusted).toEqual([]);
    expect(job.jobs).toEqual([]);
  });

  it('fails before the agent starts when a required team skill cannot be installed', async () => {
    job.installable = false;
    await expect(job.run({ skillInstalls: [Job.install] })).resolves.toMatchObject({
      status: 'failed',
      report: 'Could not install required team skill “review”.',
      usage: { lines: [] },
    });
    expect(job.jobs).toEqual([]);
  });

  it('discards the changes when a team credential appears in them', async () => {
    job.change = (folder) => writeFileSync(join(folder, '.env'), `ANTHROPIC_API_KEY=${Job.key}\n`);
    const result = await job.run();
    expect(result).toMatchObject({
      status: 'failed',
      diff: '',
      check: 'skipped',
      report: 'A team credential appeared in the changes. The diff was discarded.',
    });
    expect(JSON.stringify(result)).not.toContain(Job.key);
  });

  it('refuses changes beyond the supported result size', async () => {
    job.change = (folder) =>
      writeFileSync(join(folder, 'big.txt'), `${'line\n'.repeat(RUNNER_PATCH_MAX_BYTES / 5)}more\n`);
    await expect(job.run()).resolves.toMatchObject({
      status: 'failed',
      diff: '',
      report: 'The changes exceed the supported runner result size.',
    });
  });

  it('answers changes that fail Git’s whitespace check as failed, with the patch', async () => {
    job.change = (folder) => writeFileSync(join(folder, 'fix.txt'), 'trailing space \n');
    const result = await job.run();
    expect(result).toMatchObject({ status: 'failed', check: 'failed' });
    expect(result.diff).toContain('+trailing space ');
    expect(result.logs.at(-1)).toBe('Git diff validation failed.');
  });

  it('answers a worker that did not submit with its note, without credentials', async () => {
    job.outcome = { state: 'stopped', note: `Stopped while using ${Job.key}.` };
    await expect(job.run()).resolves.toMatchObject({
      status: 'failed',
      diff: '',
      check: 'skipped',
      report: 'Stopped while using [redacted].',
    });
  });

  it('stops the agent’s thread when the runner closes the request', async () => {
    job.change = (folder) => {
      writeFileSync(join(folder, 'fix.txt'), 'fixed\n');
      job.cancel.abort();
    };
    await job.run();
    expect(job.aborted).toEqual(['thread-1']);
  });
});
