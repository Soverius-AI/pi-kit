import { type BaseEvent, EventType } from '@ag-ui/client';
import { firstValueFrom, toArray } from 'rxjs';
import { createMapContext, interruptFinished } from '@pi-kit/pi-adapter';
import { THREAD_HYDRATION_HEADER } from '@pi-kit/protocol';
import { onTestFinished, describe, expect, it, vi } from 'vitest';
import { EventLogRepository } from '../db/event-log.repository';
import type { PiSessionService } from '../pi/pi-session.service';
import { type DialogAnswer, UiBridge } from '../pi/ui-bridge';
import { AsyncLocalStorage } from 'node:async_hooks';
import { RunPolicyScope } from '../pi/run-policy';
import { PiAgent } from './pi-agent';
import { setupRunner, FakeSessions } from './testing/pi-runner.testing';

describe('PiAgentRunner with a resume pi cannot take', () => {
  /** An open session that waits on real extension dialogs, as a run that ended in an interrupt leaves it. */
  class DialogSessions extends FakeSessions {
    readonly ui = new UiBridge();
    override abort = vi.fn(async () => undefined);
    override pendingDialogs(_threadId?: string, onlyNew?: boolean) {
      return this.ui.list(onlyNew);
    }
    markDialogsReported(_threadId: string, ids: string[]) {
      this.ui.markReported(ids);
    }
    answerDialog(_threadId: string, id: string, answer: DialogAnswer) {
      return this.ui.answer(id, answer);
    }
    subscribe() {
      return () => undefined;
    }
    onUiEvent() {
      return () => undefined;
    }
    onDialogRequested(_threadId: string, listener: () => void) {
      return this.ui.onDialog(listener);
    }
    whenPromptDone() {
      return undefined;
    }
    takeAbortedWhileWaiting() {
      return this.ui.takeAborted();
    }
  }

  /** Thread t1 suspended at a select: run r1 asked "Range?" and its log ends in that interrupt, as `PiAgent` leaves it. */
  async function setup(withDialog = true, scope?: AsyncLocalStorage<object>) {
    const { dir, log, sessions, runner } = await setupRunner(new DialogSessions());
    onTestFinished(() => sessions.ui.cancelAll());
    const carry = new Map([['t1', createMapContext({ threadId: 't1', runId: 'r1' })]]);
    const agent = new PiAgent(sessions as unknown as PiSessionService, {
      defaultCwd: dir,
      threads: {} as never,
      carry,
      relayMcp: async () => undefined,
    });
    if (scope) sessions.ui.answerScope = () => scope.getStore();
    const answer = withDialog ? sessions.ui.select('Range?', ['Week', 'Month']) : undefined;
    const dialogs = sessions.ui.list();
    sessions.ui.markReported(dialogs.map((d) => d.id));
    await log.beginRun('t1', 'r1');
    await log.append('t1', 'r1', { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
    await log.append('t1', 'r1', interruptFinished('t1', 'r1', dialogs));
    await log.endRun('r1', 'finished');
    const resume = (runId: string, value: string, ids = dialogs.map((d) => d.id)) =>
      firstValueFrom(
        runner
          .run({
            threadId: 't1',
            agent: agent.clone(),
            input: {
              threadId: 't1',
              runId,
              messages: [],
              tools: [],
              state: {},
              context: [],
              resume: ids.map((interruptId) => ({ interruptId, status: 'resolved', payload: { value } })),
            },
          } as never)
          .pipe(toArray()),
      );
    const hydrate = () =>
      firstValueFrom(
        runner.connect({ threadId: 't1', headers: { [THREAD_HYDRATION_HEADER]: '1' } } as never).pipe(toArray()),
      );
    return { log, sessions, dialogs, answer, resume, hydrate, runner };
  }
  const snapshots = async (log: EventLogRepository) =>
    (await log.read('t1')).filter((row) => row.event.type === EventType.MESSAGES_SNAPSHOT);

  it('keeps a room dialog pending when a peer submits a generic chat resume', async () => {
    const scope = new AsyncLocalStorage<object>();
    const turn = {};
    const { sessions, answer, resume } = await scope.run(turn, () => setup(true, scope));
    const events = await RunPolicyScope.relayed.run(true, () => resume('r2', 'Week'));
    expect(events.at(-1)).toMatchObject({ outcome: { type: 'interrupt' } });
    expect(sessions.ui.size).toBe(1);
    await scope.run({}, () => resume('stale-turn', 'Week'));
    expect(sessions.ui.size).toBe(1);
    await scope.run(turn, () => resume('r3', 'Month'));
    await expect(answer).resolves.toBe('Month');
  });

  it('ignores a delayed stop for a different Pi approval', async () => {
    const { runner, sessions } = await setup();
    expect(await runner.stop({ threadId: 't1', runId: 'older' } as never)).toBe(false);
    expect(sessions.abort).not.toHaveBeenCalled();
    expect(await runner.stop({ threadId: 't1', runId: 'r1' } as never)).toBe(true);
    expect(sessions.abort).toHaveBeenCalledOnce();
  });

  it('keeps the thread suspended at the interrupt when the answer is not an option, and says why', async () => {
    const { log, sessions, dialogs, resume, hydrate } = await setup();
    const events = await resume('r2', 'Year');
    expect(events).toContainEqual(
      expect.objectContaining({
        type: EventType.CUSTOM,
        name: 'pi.notify',
        value: { level: 'error', text: 'Select an available option.' },
      }),
    );
    expect(events.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED,
      runId: 'r2',
      outcome: { type: 'interrupt', interrupts: [{ id: dialogs[0].id }] },
    });
    expect(sessions.ui.size).toBe(1);
    expect(await snapshots(log)).toHaveLength(0);
    expect(await log.lastRun('t1')).toMatchObject({ runId: 'r2', status: 'finished' });
    const replay = await hydrate();
    expect(replay.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED,
      outcome: { type: 'interrupt', interrupts: [{ id: dialogs[0].id }] },
    });
  });

  it('still takes a valid answer after a refused one', async () => {
    const { log, answer, resume } = await setup();
    await resume('r2', 'Year');
    const events = await resume('r3', 'Month');
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, runId: 'r3', outcome: { type: 'success' } });
    expect(await answer).toBe('Month');
    expect(await snapshots(log)).toHaveLength(1);
    expect(await log.lastRun('t1')).toMatchObject({ runId: 'r3', status: 'finished' });
  });

  it('fails a resume that cannot apply when pi waits on nothing any more', async () => {
    const { log, resume } = await setup(false);
    const events = await resume('r2', 'Month', ['gone', 'gone']);
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: 'invalid_resume' });
    expect(events.some((event) => event.type === EventType.CUSTOM)).toBe(false);
    expect(await log.lastRun('t1')).toMatchObject({ runId: 'r2', status: 'error' });
  });
});
