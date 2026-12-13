import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BaseEvent, EventType } from '@ag-ui/client';
import { interruptFinished } from '@pi-kit/pi-adapter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../db/database.service';
import { EventLogRepository } from '../db/event-log.repository';
import { InterruptCloser } from './interrupt-closer';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** A log whose last run r2 asks a question with tool call c2 open; c1 is older and covered by the snapshot. */
async function suspended() {
  const dir = mkdtempSync(join(tmpdir(), 'pk-interrupt-closer-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = await DatabaseService.create({ dataDir: dir });
  cleanup.push(() => database.onApplicationShutdown());
  const log = new EventLogRepository(database);
  const events = [
    { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' },
    { type: EventType.TOOL_CALL_START, toolCallId: 'c1', toolCallName: 'write', parentMessageId: 'a1' },
    { type: EventType.MESSAGES_SNAPSHOT, messages: [{ id: 'u1', role: 'user', content: 'one' }] },
    { type: EventType.RUN_FINISHED, threadId: 't1', runId: 'r1' },
  ] as BaseEvent[];
  for (const event of events) await log.append('t1', 'r1', event);
  const snapshot = await log.lastSnapshotSeq('t1');
  await log.append('t1', 'r2', { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r2' } as BaseEvent);
  await log.append('t1', 'r2', {
    type: EventType.TOOL_CALL_START,
    toolCallId: 'c2',
    toolCallName: 'bash',
    parentMessageId: 'a2',
  } as BaseEvent);
  const interrupt = await log.append(
    't1',
    'r2',
    interruptFinished('t1', 'r2', [{ id: 'question', request: { method: 'input', title: 'Continue?' } }]),
  );
  await log.append('other', 'x', { type: EventType.RUN_STARTED, threadId: 'other', runId: 'x' } as BaseEvent);
  const read = vi.spyOn(log, 'read');
  const readAfter = vi.spyOn(log, 'readAfter');
  return { log, snapshot, interrupt, read, readAfter, closer: new InterruptCloser(log) };
}

describe('InterruptCloser', () => {
  it('reads the newest row through the thread index, not another thread’s', async () => {
    const { log, interrupt } = await suspended();
    expect(await log.last('t1')).toMatchObject({
      seq: interrupt,
      runId: 'r2',
      event: { type: EventType.RUN_FINISHED },
    });
    expect(await log.last('missing')).toBeUndefined();
  });

  it('expires an orphaned interrupt from the final row alone', async () => {
    const { log, interrupt, read, readAfter, closer } = await suspended();
    await closer.close('t1', false);
    expect(read).not.toHaveBeenCalled();
    expect(readAfter).not.toHaveBeenCalled();
    const added = await log.readAfter('t1', interrupt);
    expect(added.map(({ event }) => event.type)).toEqual([EventType.RUN_STARTED, EventType.RUN_ERROR]);
    expect(added[1].event).toMatchObject({ code: 'aborted' });
  });

  it('closes only the unfinished segment after the last snapshot when a suspended run is stopped', async () => {
    const { log, snapshot, interrupt, read, readAfter, closer } = await suspended();
    await closer.close('t1', true, 'r2');
    expect(read).not.toHaveBeenCalled();
    expect(readAfter.mock.calls).toEqual([['t1', snapshot]]);
    readAfter.mockClear();
    const added = await log.readAfter('t1', interrupt);
    const runId = added[0].runId as string;
    expect(runId).toMatch(/^expired-/);
    expect(added.map(({ event }) => event)).toMatchObject([
      { type: EventType.RUN_STARTED, runId },
      { type: EventType.TOOL_CALL_END, toolCallId: 'c2' },
      { type: EventType.TOOL_CALL_RESULT, toolCallId: 'c2' },
      { type: EventType.RUN_FINISHED, runId, result: { aborted: true } },
    ]);
    expect((await log.lastRun('t1'))?.status).toBe('aborted');
  });

  it('leaves the log alone when it ends elsewhere or belongs to another run', async () => {
    const { log, interrupt, readAfter, closer } = await suspended();
    await closer.close('t1', true, 'r1');
    await closer.close('other', false);
    expect(readAfter).not.toHaveBeenCalled();
    expect(await log.last('t1')).toMatchObject({ seq: interrupt });
    expect(await log.count('other')).toBe(1);
  });
});
