import { type BaseEvent, EventType } from '@ag-ui/client';
import { closeRun, isInterrupt } from '@pi-kit/pi-adapter';
import { randomUUID } from 'node:crypto';
import type { EventLogRepository } from '../db/event-log.repository';

type InterruptLog = Pick<
  EventLogRepository,
  'last' | 'lastSnapshotSeq' | 'readAfter' | 'append' | 'beginRun' | 'endRun'
>;

/**
 * Closes a replay log that ends in an interrupt nobody can answer any more. Only the final row decides, so an idle
 * reconnect costs one indexed lookup. The unfinished segment after the last snapshot is read only when it must be closed.
 */
export class InterruptCloser {
  constructor(private readonly log: InterruptLog) {}

  async close(threadId: string, stopped: boolean, expectedRunId?: string): Promise<void> {
    const last = await this.log.last(threadId);
    if (!last || (expectedRunId !== undefined && last.runId !== expectedRunId) || !isInterrupt(last.event)) return;
    // Read the open segment before the cancellation run adds its own RUN_STARTED.
    const current = stopped
      ? (await this.log.readAfter(threadId, await this.log.lastSnapshotSeq(threadId))).map(({ event }) => event)
      : [];
    const runId = `expired-${randomUUID()}`;
    if (stopped) await this.log.beginRun(threadId, runId);
    await this.log.append(threadId, runId, { type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
    if (stopped) {
      // The previous run ended with an interrupt. Close unfinished tool calls in a separate cancellation run.
      for (const event of closeRun(current, { message: 'Stopped while waiting for permission.', code: 'aborted' }))
        await this.log.append(threadId, runId, event);
      await this.log.append(threadId, runId, {
        type: EventType.RUN_FINISHED,
        threadId,
        runId,
        result: { aborted: true },
      } as BaseEvent);
      await this.log.endRun(runId, 'aborted');
      return;
    }
    await this.log.append(threadId, runId, {
      type: EventType.RUN_ERROR,
      message: 'The agent stopped while waiting for an answer.',
      code: 'aborted',
    } as BaseEvent);
  }
}
