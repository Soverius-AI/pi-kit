import { Inject, Injectable } from '@nestjs/common';
import {
  RUNNER_PATCH_MAX_BYTES,
  UsageMeasurementBuilder,
  type RunnerResult,
  type RunnerWorkInput,
} from '@pi-kit/remote-protocol';
import type { z } from 'zod';
import { CloudLink } from '../cloud-host/cloud-link';
import { CloudRunPolicy } from '../cloud-host/cloud-run-policy';
import { CloudSkills } from '../cloud-host/cloud-skills.service';
import { PiSessionService } from '../pi/pi-session.service';
import { TrustService } from '../pi/trust.service';
import { RoomWorkerRunner } from '../rooms/room-worker-runner';
import { readThreadUsage } from '../session/usage';
import { ThreadsService } from '../threads/threads.service';
import { out, run } from '../worktree/worktree-git';

export type RunnerWork = z.infer<typeof RunnerWorkInput>;
export type RunnerWorkResult = z.infer<typeof RunnerResult>;

@Injectable()
export class RunnerWorkService {
  constructor(
    @Inject(CloudLink) private readonly link: Pick<CloudLink, 'runnerWorkspace'>,
    private readonly worker: RoomWorkerRunner,
    private readonly trust: TrustService,
    private readonly sessions: PiSessionService,
    private readonly threads: ThreadsService,
    private readonly skills: CloudSkills,
    private readonly policies: CloudRunPolicy,
  ) {}

  get project(): string | undefined {
    return this.link.runnerWorkspace;
  }

  async execute(project: string, work: RunnerWork, cancelled: AbortSignal): Promise<RunnerWorkResult> {
    const { commit, title, instruction, requiredSkills, skillInstalls, keys } = work;
    const credentials = Object.values(keys);
    if ((await out(project, ['rev-parse', 'HEAD'])).trim() !== commit)
      return {
        ...RunnerWorkService.failure('The checkout does not match the pinned commit.', credentials),
        usage: { lines: [] },
      };
    await this.trust.decide(project, 'once');
    let thread: string | undefined;
    const abort = () => {
      if (thread) void this.sessions.abort(thread).catch(() => undefined);
    };
    cancelled.addEventListener('abort', abort, { once: true });
    try {
      for (const install of skillInstalls ?? []) {
        if (cancelled.aborted) throw new Error('The runner cancelled the job.');
        if (!(await this.skills.ensure(install).catch(() => false)))
          return this.measured(
            thread,
            RunnerWorkService.failure(`Could not install required team skill “${install.name}”.`, credentials),
          );
      }
      const result = await this.policies.run({ requiredSkills, skillInstalls, keys }, () =>
        this.worker.run({
          project,
          title,
          brief: instruction,
          acceptance: '',
          base: commit,
          unattended: true,
          onThread: async (id) => {
            if (cancelled.aborted) throw new Error('The runner cancelled the job.');
            thread = id;
          },
        }),
      );
      if (result.state !== 'submitted' || !result.folder || !result.head)
        return this.measured(thread, RunnerWorkService.failure(result.note, credentials));
      const diff = await out(result.folder, ['diff', '--binary', '--no-ext-diff', commit, result.head]);
      if (Buffer.byteLength(diff) > RUNNER_PATCH_MAX_BYTES)
        return this.measured(
          thread,
          RunnerWorkService.failure('The changes exceed the supported runner result size.', credentials),
        );
      if (credentials.some((key) => key && diff.includes(key)))
        return this.measured(
          thread,
          RunnerWorkService.failure('A team credential appeared in the changes. The diff was discarded.', credentials),
        );
      const check = await run(result.folder, ['diff', '--check', '--no-ext-diff', commit, result.head]);
      return this.measured(thread, {
        status: check.ok ? 'succeeded' : 'failed',
        report: RunnerWorkService.redact(result.report ?? result.note, credentials),
        diff,
        check: check.ok ? 'passed' : 'failed',
        logs: [
          'Pinned commit verified.',
          'Agent finished in a new worktree.',
          check.ok ? 'Git diff validation passed.' : 'Git diff validation failed.',
        ],
      });
    } finally {
      cancelled.removeEventListener('abort', abort);
    }
  }

  private async measured(thread: string | undefined, result: RunnerWorkResult): Promise<RunnerWorkResult> {
    if (!thread) return { ...result, usage: { lines: [] } };
    try {
      const usage = await readThreadUsage(await this.threads.sessionPathOf(thread), thread);
      return usage.sessionFile === null
        ? result
        : { ...result, usage: UsageMeasurementBuilder.fromCharges(usage.byModel) };
    } catch {
      return result;
    }
  }

  private static redact(value: string, credentials: readonly (string | undefined)[]): string {
    for (const key of credentials) if (key) value = value.replaceAll(key, '[redacted]');
    return value.slice(0, 8000);
  }

  private static failure(report: string, credentials: readonly (string | undefined)[]): RunnerWorkResult {
    return {
      status: 'failed',
      diff: '',
      check: 'skipped',
      report: RunnerWorkService.redact(report, credentials),
      logs: [],
    };
  }
}
