import { setTimeout as sleep } from 'node:timers/promises';
import { RUNNER_RESULT_MAX_BYTES, type RunnerCompletionInput } from '@pi-kit/remote-protocol';
import { FailedRunnerResult } from './failed-runner-result';
import type { HostJobExecution } from './host-job-execution';
import { RunnerEnvironment } from './runner-environment';
import { RelayRequestFailed, RunnerRelay, UnreadableClaim, type RunnerJobClaim } from './runner-relay';
import { ShutdownSignal } from './shutdown-signal';

export class RunnerJobLoop {
  static readonly claimIntervalMs = 3000;
  static readonly unreadableClaimWaitLimitMs = 5 * 60 * 1000;
  static readonly missedHeartbeats = 3;
  static readonly uploadAttempts = 3;
  static readonly uploadRetryMs = 500;

  constructor(
    private readonly relay: RunnerRelay,
    private readonly host: HostJobExecution,
    private readonly once: boolean,
    private readonly wait: (ms: number, signal: AbortSignal) => Promise<void> = RunnerJobLoop.pause,
  ) {}

  static claimWaitMs(unreadableClaims: number): number {
    return Math.min(
      RunnerJobLoop.claimIntervalMs * 2 ** Math.max(0, unreadableClaims - 1),
      RunnerJobLoop.unreadableClaimWaitLimitMs,
    );
  }

  static pause(this: void, ms: number, signal: AbortSignal): Promise<void> {
    return sleep(ms, undefined, { signal }).catch(() => undefined);
  }

  async run(): Promise<void> {
    const shutdown = new ShutdownSignal();
    let unreadableClaims = 0;
    try {
      while (!shutdown.signal.aborted) {
        try {
          const claim = await this.relay.claim(
            RunnerEnvironment.read('PI_KIT_RUNNER_PROVIDER') || undefined,
            shutdown.signal,
          );
          unreadableClaims = 0;
          if (claim) await this.work(claim, shutdown.signal);
          if (this.once) return;
        } catch (error) {
          if (shutdown.signal.aborted) return;
          if (error instanceof RelayRequestFailed && error.status === 422)
            throw new Error('Configure an approved model provider on this runner.', { cause: error });
          if (error instanceof UnreadableClaim) {
            unreadableClaims += 1;
            await this.releaseUnreadable(error, RunnerJobLoop.claimWaitMs(unreadableClaims), shutdown.signal);
          }
          if (this.once || RunnerRelay.leaseLost(error)) throw error;
          if (!(error instanceof UnreadableClaim)) console.error('Cloud is unavailable. The runner will reconnect.');
        }
        await this.wait(RunnerJobLoop.claimWaitMs(unreadableClaims), shutdown.signal);
      }
    } finally {
      shutdown.release();
    }
  }

  private async releaseUnreadable(claim: UnreadableClaim, waitMs: number, signal: AbortSignal): Promise<void> {
    const unread = claim.lease
      ? `Cloud assigned job ${claim.lease.id}, but this runner could not read its work`
      : 'Cloud assigned a job, but this runner could not read which one';
    const next = this.once ? '' : ` It will ask again in ${waitMs / 1000} seconds.`;
    try {
      await this.relay.release(claim.lease, signal);
      console.error(`${unread}. It gave ${claim.lease ? 'the job' : 'any job it held'} back to Cloud.${next}`);
    } catch (error) {
      console.error(
        error instanceof RelayRequestFailed && error.status === 409
          ? `${unread}. Cloud had already taken the job back.${next}`
          : `${unread} or give it back. The job stays leased until Cloud reclaims it.${next}`,
      );
    }
  }

  private async work(claim: RunnerJobClaim, shutdown: AbortSignal): Promise<void> {
    const local = new AbortController();
    const signal = AbortSignal.any([shutdown, local.signal]);
    const renewing = this.renewLease(claim, signal, local).catch(() => undefined);
    try {
      const result = await this.host.run(claim.work, signal);
      const completion: RunnerCompletionInput = { attempt: claim.attempt, result };
      if (Buffer.byteLength(JSON.stringify(completion)) > RUNNER_RESULT_MAX_BYTES)
        completion.result = FailedRunnerResult.of(FailedRunnerResult.oversized);
      for (let attempt = 1; attempt <= RunnerJobLoop.uploadAttempts; attempt++) {
        try {
          await this.relay.complete(claim, completion, signal);
          return;
        } catch (error) {
          if (RunnerRelay.leaseLost(error) || signal.aborted) return;
          if (attempt === RunnerJobLoop.uploadAttempts) throw error;
          await sleep(RunnerJobLoop.uploadRetryMs, undefined, { signal });
        }
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      local.abort();
      await renewing;
    }
  }

  private async renewLease(claim: RunnerJobClaim, signal: AbortSignal, local: AbortController): Promise<void> {
    let confirmed = Date.now();
    while (!signal.aborted) {
      await sleep(claim.heartbeatMs, undefined, { signal });
      if (Date.now() - confirmed >= claim.heartbeatMs * RunnerJobLoop.missedHeartbeats) break;
      try {
        await this.relay.heartbeat(claim, signal);
        confirmed = Date.now();
      } catch (error) {
        if (RunnerRelay.leaseLost(error)) break;
      }
    }
    local.abort();
  }
}
