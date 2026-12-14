import { type BaseEvent, EventType } from '@ag-ui/client';
import { Observable, Subject, firstValueFrom, of, toArray } from 'rxjs';
import { interruptFinished, type PendingDialog } from '@pi-kit/pi-adapter';
import { THREAD_HYDRATION_HEADER } from '@pi-kit/protocol';
import { describe, expect, it, vi } from 'vitest';
import { EventLogRepository } from '../db/event-log.repository';
import { sessionMtime } from '../threads/session-files';
import { setupRunner, FakeSessions } from './testing/pi-runner.testing';
import { hydrateThread } from './thread-hydration';

describe('PiAgentRunner replay compaction', () => {
  async function setup() {
    const host = await setupRunner(new FakeSessions());
    const input = { threadId: 't1', runId: 'r1', messages: [], tools: [], state: {}, context: [] };
    const events = [
      { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' },
      { type: EventType.TOOL_CALL_START, toolCallId: 'c1', toolCallName: 'write', parentMessageId: 'a1' },
      ...Array.from({ length: 3000 }, () => ({ type: EventType.TOOL_CALL_ARGS, toolCallId: 'c1', delta: 'x' })),
      { type: EventType.TOOL_CALL_END, toolCallId: 'c1' },
      { type: EventType.RUN_FINISHED, threadId: 't1', runId: 'r1' },
    ] as BaseEvent[];
    return { ...host, input, events };
  }

  it('recovers a report missed before a crash exactly once while preserving the previous transcript and abort', async () => {
    const { log, runner, sessions } = await setup();
    const report = (ref: string) => ({
      type: 'custom_message',
      id: ref,
      customType: 'pikit.agent-report',
      display: true,
      content: 'Tests pass.',
      details: { agentId: 'tester', name: 'tester', ref },
    });
    const session = { id: 't1', entries: [report('first'), report('second')] };
    sessions.readSession.mockResolvedValue(session);
    await log.append('t1', 'previous', {
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [
        { id: 'prompt', role: 'user', content: 'Check the tests.' },
        { id: 'streamed', role: 'user', content: 'Tests pass.', subagentRunId: 'tester/first' },
      ],
    } as BaseEvent);
    await log.beginRun('t1', 'turn-report');
    await log.append('t1', 'turn-report', {
      type: EventType.RUN_STARTED,
      threadId: 't1',
      runId: 'turn-report',
    } as BaseEvent);

    await runner.onModuleInit();
    const replay = await firstValueFrom(runner.connect({ threadId: 't1' }).pipe(toArray()));
    expect(hydrateThread(replay).messages).toMatchObject([
      { content: 'Check the tests.' },
      { content: 'Tests pass.', subagentRunId: 'tester/first' },
      { content: 'Tests pass.', subagentRunId: 'tester/second' },
    ]);
    expect(replay.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: 'aborted' });
    expect(await log.lastRun('t1')).toMatchObject({ runId: 'turn-report', status: 'aborted' });
  });

  it('compacts argument chunks when a real run finishes and delivers its snapshot once', async () => {
    const { log, runner, input, events } = await setup();
    const agent = {
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          void (async () => {
            for (const event of [...events.slice(0, 152), ...events.slice(-2)]) {
              if (subscriber.closed) return;
              subscriber.next(event);
              await new Promise((resolve) => setTimeout(resolve, 1));
            }
            subscriber.complete();
          })();
        }),
    };
    const live = await firstValueFrom(runner.run({ threadId: 't1', agent: agent as never, input }).pipe(toArray()));
    expect(live.filter((e) => e.type === EventType.MESSAGES_SNAPSHOT)).toHaveLength(1);
    const stored = (await log.read('t1')).map((s) => s.event);
    expect(stored.filter((e) => e.type === EventType.MESSAGES_SNAPSHOT)).toHaveLength(1);
    expect(stored.filter((e) => e.type === EventType.TOOL_CALL_ARGS)).toHaveLength(0);
    expect(stored.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect((await log.lastRun('t1'))?.status).toBe('finished');
  });

  it.each(['dialog', 'streaming'])(
    'keeps a live %s prompt’s question and tool state across reconnects, even with a stale file timestamp',
    async (owner) => {
      const { log, threads, runner, sessionFile, sessions } = await setup();
      sessions.streaming = owner === 'streaming';
      const dialogs: PendingDialog[] = [
        { id: 'question', request: { method: 'input', title: 'Where are you seeing the name?', toolCallId: 'ask1' } },
      ];
      sessions.dialogs = owner === 'dialog' ? dialogs : [];
      const events = [
        { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' },
        { type: EventType.TOOL_CALL_START, toolCallId: 'ask1', toolCallName: 'ask_user', parentMessageId: 'a1' },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: 'ask1',
          delta: '{"question":"Where are you seeing the name?"}',
        },
        { type: EventType.TOOL_CALL_END, toolCallId: 'ask1' },
        {
          type: EventType.ACTIVITY_SNAPSHOT,
          messageId: 'tool:ask1',
          activityType: 'pi.tool',
          content: { toolCallId: 'ask1', toolName: 'ask_user', status: 'running', startedAt: Date.now() },
        },
        interruptFinished('t1', 'r1', dialogs),
      ] as BaseEvent[];
      let lastSeq = 0;
      for (const event of events) lastSeq = await log.append('t1', 'r1', event);
      await threads.setLogMtime('t1', (sessionMtime(sessionFile) ?? 1) - 1);
      const cursor = log.cursor('t1', lastSeq);
      for (let visit = 0; visit < 2; visit++) {
        const replay = await firstValueFrom(runner.connect({ threadId: 't1' }).pipe(toArray()));
        expect(replay.slice(1)).toMatchObject(events);
        expect(replay.at(-1)).toMatchObject({ outcome: { type: 'interrupt', interrupts: [{ id: 'question' }] } });
        expect(sessions.readSession).not.toHaveBeenCalled();
        expect(await log.resolveCursor('t1', cursor)).toBeDefined();
      }
      await runner.publishBranch('t1');
      expect((await log.read('t1')).map((stored) => stored.event)).toEqual(events);
    },
  );

  it('holds toolbar changes while suspended, then delivers them inside the resumed run', async () => {
    const { log, runner, input, sessions } = await setup();
    await runner.onModuleInit();
    sessions.dialogs = [{ id: 'question', request: { method: 'input', title: 'Continue?' } }];
    const terminal = interruptFinished('t1', 'r1', sessions.dialogs);
    await log.append('t1', 'r1', terminal);
    sessions.register({ op: 'action', id: 'later', label: 'Later', text: '/later' });
    const replay = await firstValueFrom(runner.connect({ threadId: 't1' }).pipe(toArray()));
    expect(replay.slice(1)).toMatchObject([terminal]);
    sessions.dialogs = [];
    const runId = 'resume';
    const events = [
      { type: EventType.RUN_STARTED, threadId: 't1', runId },
      { type: EventType.RUN_FINISHED, threadId: 't1', runId },
    ] as BaseEvent[];
    const resumed = await firstValueFrom(
      runner
        .run({ threadId: 't1', agent: { run: () => of(...events) } as never, input: { ...input, runId } })
        .pipe(toArray()),
    );
    expect(resumed.slice(0, 2)).toMatchObject([
      events[0],
      { type: EventType.CUSTOM, name: 'pi.composer', value: { id: 'later' } },
    ]);
    expect(
      (await log.read('t1'))
        .filter((stored) => stored.event.type === EventType.RUN_STARTED)
        .map((stored) => stored.runId),
    ).toEqual([runId]);
  });

  it('rechecks prompt ownership after an asynchronous session read before replacing its event log', async () => {
    const { log, threads, runner, sessionFile, sessions } = await setup();
    await threads.setLogMtime('t1', (sessionMtime(sessionFile) ?? 1) - 1);
    sessions.readSession.mockImplementationOnce(async () => {
      sessions.streaming = true;
      sessions.dialogs = [{ id: 'question', request: { method: 'input', title: 'Continue?' } }];
      await log.append('t1', 'r1', interruptFinished('t1', 'r1', sessions.dialogs));
      return { entries: [] };
    });
    const replay = await firstValueFrom(runner.connect({ threadId: 't1' }).pipe(toArray()));
    expect(replay.at(-1)).toMatchObject({ outcome: { type: 'interrupt' } });
    expect(replay.some((event) => event.type === EventType.MESSAGES_SNAPSHOT)).toBe(false);
  });

  it('records the session checkpoint at an interrupt without replacing its streamed history', async () => {
    const { log, threads, runner, input, sessionFile, sessions } = await setup();
    sessions.dialogs = [{ id: 'question', request: { method: 'input', title: 'Continue?' } }];
    const events = [
      { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' },
      interruptFinished('t1', 'r1', sessions.dialogs),
    ] as BaseEvent[];
    await firstValueFrom(
      runner.run({ threadId: 't1', agent: { run: () => of(...events) } as never, input }).pipe(toArray()),
    );
    expect((await threads.get('t1'))?.logMtime).toBe(sessionMtime(sessionFile));
    expect((await log.read('t1')).map((stored) => stored.event)).toEqual(expect.arrayContaining([events[1]]));
    expect((await log.read('t1')).some((stored) => stored.event.type === EventType.MESSAGES_SNAPSHOT)).toBe(false);
  });

  it('explains cached v0.9 surfaces on replay and hydration without rewriting the log', async () => {
    const { log, threads, runner, events, sessionFile, sessions } = await setup();
    const first = await log.append('t1', 'r1', events[0]);
    const oldSurface = {
      id: 'a2ui-surface-c1',
      role: 'activity',
      activityType: 'a2ui-surface',
      content: { a2ui_operations: [{ version: 'v0.9', createSurface: { surfaceId: 'chart' } }] },
    };
    const user = { id: 'u1', role: 'user', content: 'Show chart' };
    await log.append('t1', 'r1', {
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [user, oldSurface],
    } as BaseEvent);
    await log.append('t1', 'r1', events[events.length - 1]);
    await threads.setLogMtime('t1', sessionMtime(sessionFile));
    const before = await log.read('t1');
    const card = {
      id: 'generative-ui-surface-c1',
      activityType: 'generative-ui-surface',
      content: {
        surfaceId: 'c1',
        status: 'error',
        operations: [],
        rejected: [{ reason: expect.stringMatching(/older A2UI/) }],
      },
    };
    const connect = (headers: Record<string, string>) =>
      firstValueFrom(runner.connect({ threadId: 't1', headers }).pipe(toArray()));
    const replay = await connect({ 'x-pi-kit-replay-cursor': log.cursor('t1', first) });
    expect(replay[1]).toMatchObject({ type: EventType.MESSAGES_SNAPSHOT, messages: [user, card] });
    const hydrated = await connect({ [THREAD_HYDRATION_HEADER]: '1' });
    expect(hydrated[2]).toMatchObject({ name: 'pi.thread.hydrate', value: { messages: [user, card] } });
    expect(sessions.readSession).not.toHaveBeenCalled();
    expect(await log.read('t1')).toEqual(before);
  });

  it('repairs an oversized legacy log on connect, including deltas before its previous snapshot', async () => {
    const { log, threads, runner, events, sessionFile } = await setup();
    for (const e of events.slice(0, -1)) await log.append('t1', 'r1', e);
    // The duplicate snapshot has already been deleted by the old incremental pass; its deltas survived.
    await log.append('t1', 'r1', {
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [{ id: 'u1', role: 'user', content: 'one' }],
    } as BaseEvent);
    await log.append('t1', 'r1', events[events.length - 1]);
    await log.append('t1', 'r2', { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r2' } as BaseEvent);
    await log.append('t1', 'r2', {
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [{ id: 'u2', role: 'user', content: 'two' }],
    } as BaseEvent);
    await log.append('t1', 'r2', { type: EventType.RUN_FINISHED, threadId: 't1', runId: 'r2' } as BaseEvent);
    await threads.setLogMtime('t1', sessionMtime(sessionFile));
    const replay = await firstValueFrom(runner.connect({ threadId: 't1' } as never).pipe(toArray()));
    expect(replay.filter((e) => e.type === EventType.TOOL_CALL_ARGS)).toHaveLength(0);
    expect(replay.filter((e) => e.type === EventType.MESSAGES_SNAPSHOT)).toMatchObject([
      { type: EventType.MESSAGES_SNAPSHOT, messages: [{ id: 'u2', role: 'user', content: 'two' }] },
    ]);
    expect(await log.count('t1')).toBeLessThan(10);
    expect(replay.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it('sends only new events for a retained cursor, and no history when nothing changed', async () => {
    const { log, threads, runner, sessionFile } = await setup();
    await threads.setLogMtime('t1', sessionMtime(sessionFile));
    const first = await log.append('t1', 'r1', {
      type: EventType.RUN_STARTED,
      threadId: 't1',
      runId: 'r1',
    } as BaseEvent);
    const cursor = log.cursor('t1', first);
    const connect = () =>
      firstValueFrom(runner.connect({ threadId: 't1', headers: { 'x-pi-kit-replay-cursor': cursor } }).pipe(toArray()));
    expect(await connect()).toEqual([{ type: EventType.CUSTOM, name: 'pi.replay', value: { reset: false } }]);
    await log.append('t1', 'r1', {
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'a1',
      role: 'assistant',
    } as BaseEvent);
    const delta = await connect();
    expect(delta.map((e) => e.type)).toEqual([EventType.CUSTOM, EventType.TEXT_MESSAGE_START]);
    expect(delta[1].metadata?.['piKitReplayCursor']).toBe(log.cursor('t1', first + 1));
  });

  it('answers an up-to-date cursor without reading the stored transcript', async () => {
    const { log, threads, runner, sessionFile } = await setup();
    await threads.setLogMtime('t1', sessionMtime(sessionFile));
    const messages = Array.from({ length: 500 }, (_, i) => ({
      id: `m${i}`,
      role: 'user',
      content: 'x'.repeat(1000),
    }));
    await log.append('t1', 'r1', { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
    await log.append('t1', 'r1', { type: EventType.MESSAGES_SNAPSHOT, messages } as BaseEvent);
    const seq = await log.append('t1', 'r1', {
      type: EventType.RUN_FINISHED,
      threadId: 't1',
      runId: 'r1',
    } as BaseEvent);
    const read = vi.spyOn(log, 'read');
    const readAfter = vi.spyOn(log, 'readAfter');
    const replay = await firstValueFrom(
      runner.connect({ threadId: 't1', headers: { 'x-pi-kit-replay-cursor': log.cursor('t1', seq) } }).pipe(toArray()),
    );
    expect(replay).toEqual([{ type: EventType.CUSTOM, name: 'pi.replay', value: { reset: false } }]);
    expect(read).not.toHaveBeenCalled();
    expect(readAfter.mock.calls).toEqual([['t1', seq]]);
  });

  it('expires an orphaned interrupt behind an up-to-date cursor from the final row alone', async () => {
    const { log, threads, runner, sessionFile } = await setup();
    await threads.setLogMtime('t1', sessionMtime(sessionFile));
    await log.append('t1', 'r1', { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
    const seq = await log.append(
      't1',
      'r1',
      interruptFinished('t1', 'r1', [{ id: 'question', request: { method: 'input', title: 'Continue?' } }]),
    );
    const read = vi.spyOn(log, 'read');
    const readAfter = vi.spyOn(log, 'readAfter');
    const replay = await firstValueFrom(
      runner.connect({ threadId: 't1', headers: { 'x-pi-kit-replay-cursor': log.cursor('t1', seq) } }).pipe(toArray()),
    );
    expect(replay.map((e) => e.type)).toEqual([EventType.CUSTOM, EventType.RUN_STARTED, EventType.RUN_ERROR]);
    expect(replay.at(-1)).toMatchObject({ code: 'aborted' });
    expect(read).not.toHaveBeenCalled();
    expect(readAfter.mock.calls).toEqual([['t1', seq]]);
  });

  it('hydrates a cold client once without changing or compacting its AG-UI log', async () => {
    const { log, threads, runner, sessionFile, events } = await setup();
    await threads.setLogMtime('t1', sessionMtime(sessionFile));
    for (const event of events) await log.append('t1', 'r1', event);
    const before = await log.read('t1');
    const response = await firstValueFrom(
      runner.connect({ threadId: 't1', headers: { 'x-pi-kit-hydrate': '1' } }).pipe(toArray()),
    );
    expect(response.map((e) => e.type)).toEqual(['CUSTOM', 'RUN_STARTED', 'CUSTOM', 'RUN_FINISHED']);
    expect(response[2]).toMatchObject({
      name: 'pi.thread.hydrate',
      value: {
        messages: [{ id: 'a1', toolCalls: [{ id: 'c1', function: { arguments: 'x'.repeat(3000) } }] }],
      },
    });
    expect(await log.read('t1')).toEqual(before);
    const cursor = response[2].metadata?.['piKitReplayCursor'] as string;
    const unchanged = await firstValueFrom(
      runner
        .connect({
          threadId: 't1',
          headers: {
            'x-pi-kit-hydrate': '1',
            'x-pi-kit-replay-cursor': cursor,
          },
        })
        .pipe(toArray()),
    );
    expect(unchanged).toEqual([{ type: EventType.CUSTOM, name: 'pi.replay', value: { reset: false, running: false } }]);
  });

  it('joins the live AG-UI stream exactly after hydration, keeping partial arguments intact', async () => {
    const { log, runner, input } = await setup();
    const source = new Subject<BaseEvent>();
    const live: BaseEvent[] = [];
    const running = runner.run({ threadId: 't1', input, agent: { run: () => source } as never }).subscribe();
    await vi.waitFor(() => expect(source.observed).toBe(true));
    source.next({ type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
    source.next({
      type: EventType.TOOL_CALL_START,
      toolCallId: 'c1',
      parentMessageId: 'a1',
      toolCallName: 'write',
    } as BaseEvent);
    source.next({ type: EventType.TOOL_CALL_ARGS, toolCallId: 'c1', delta: '{"path":"a"' } as BaseEvent);
    const connection = runner
      .connect({ threadId: 't1', headers: { 'x-pi-kit-hydrate': '1' } })
      .subscribe((e) => live.push(e));
    try {
      await vi.waitFor(() => expect(live[2]).toBeDefined());
      expect(live[2]).toMatchObject({
        name: 'pi.thread.hydrate',
        value: { messages: [{ toolCalls: [{ function: { arguments: '{"path":"a"' } }] }] },
      });
      expect(live.filter((e) => e.type === EventType.TOOL_CALL_ARGS)).toHaveLength(0);
      source.next({ type: EventType.TOOL_CALL_ARGS, toolCallId: 'c1', delta: '}' } as BaseEvent);
      await vi.waitFor(() => expect(live.filter((e) => e.type === EventType.TOOL_CALL_ARGS)).toHaveLength(1));
      expect(live.at(-1)).toMatchObject({ delta: '}' });
      const seq = await log.resolveCursor('t1', live[2].metadata?.['piKitReplayCursor'] as string);
      expect((await log.readAfter('t1', seq as number)).map((e) => e.event)).toEqual([
        { type: EventType.TOOL_CALL_ARGS, toolCallId: 'c1', delta: '}' },
      ]);
    } finally {
      connection.unsubscribe();
      source.next({ type: EventType.RUN_FINISHED, threadId: 't1', runId: 'r1' } as BaseEvent);
      running.unsubscribe();
    }
  });

  it('resets a cached transcript if its log was rebuilt or its cursor row was compacted away', async () => {
    const { database, log, threads, runner, sessionFile } = await setup();
    await threads.setLogMtime('t1', sessionMtime(sessionFile));
    const event = { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent;
    const seq = await log.append('t1', 'r1', event);
    const cursor = log.cursor('t1', seq);
    await log.clear('t1');
    await log.append('t1', 'r1', event); // Same numeric seq, different log generation.
    const replay = await firstValueFrom(
      runner.connect({ threadId: 't1', headers: { 'x-pi-kit-replay-cursor': cursor } }).pipe(toArray()),
    );
    expect(replay[0]).toMatchObject({ value: { reset: true } });
    const current = log.cursor('t1', seq);
    await log.deleteSeqs('t1', [seq]);
    expect(await log.resolveCursor('t1', current)).toBeUndefined();
    expect(await new EventLogRepository(database).resolveCursor('t1', current)).toBeUndefined();
  });
});
