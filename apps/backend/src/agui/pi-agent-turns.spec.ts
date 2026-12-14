import { type BaseEvent, EventType } from '@ag-ui/client';
import { Observable, firstValueFrom, of, tap, toArray } from 'rxjs';
import { type ComposerRegistration } from '@pi-kit/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { PiSessionService } from '../pi/pi-session.service';
import { composerChanges } from './composer-log';
import { PiAgent } from './pi-agent';
import { setupRunner, FakeSessions } from './testing/pi-runner.testing';

describe('PiAgentRunner.publishBranch (a leaf change outside a run)', () => {
  it('writes a run with a snapshot of the new branch and a pi.tree signal into the replay log', async () => {
    const { log, sessions } = await setupRunner(new FakeSessions());
    await sessions.moveTo('a2');
    const events = (await log.read('t1')).map((s) => s.event);
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.MESSAGES_SNAPSHOT,
      EventType.CUSTOM,
      EventType.RUN_FINISHED,
    ]);
    const snapshot = events[1] as unknown as { messages: { id: string; role: string }[] };
    expect(snapshot.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
    expect(events[2]).toMatchObject({ name: 'pi.tree', value: { leafId: 'a2', changed: ['a2'] } });
    // It is not a run: nothing holds the thread's lock.
    expect(await log.lastRun('t1')).toBeUndefined();
  });

  it('replaces the earlier snapshot when the leaf moves again, so the log does not pile up snapshots', async () => {
    const { log, sessions } = await setupRunner(new FakeSessions());
    await sessions.moveTo('a2');
    await sessions.moveTo('a1');
    const snapshots = (await log.read('t1')).filter((s) => s.event.type === EventType.MESSAGES_SNAPSHOT);
    expect(snapshots).toHaveLength(1);
    expect((snapshots[0].event as unknown as { messages: { id: string }[] }).messages.map((m) => m.id)).toEqual([
      'u1',
      'a1',
    ]);
  });

  it('records the leaf, the fork count and a valid log in the thread row', async () => {
    const { threads, sessions } = await setupRunner(new FakeSessions());
    await sessions.moveTo('a2');
    const row = await threads.get('t1');
    expect(row).toMatchObject({ leafId: 'a2', forkCount: 1 });
    expect(row?.leafMtime).not.toBeNull();
    expect(row?.logMtime).toBe(row?.leafMtime);
  });
});

describe('PiAgentRunner.publishUiEvent (toolbar registrations outside a run)', () => {
  const hello: ComposerRegistration = { op: 'action', id: 'hello', label: 'Say hello', text: '/hello ' };

  const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 80));

  async function registerActions() {
    const host = await setupRunner(new FakeSessions());
    const { sessions } = host;
    sessions.register(hello);
    sessions.register({ op: 'suggestion', id: 'ask', title: 'Ask', text: 'apple' });
    return host;
  }

  it('writes registrations that arrive together into one small run of their own, as pi.composer custom events', async () => {
    const { log } = await registerActions();
    expect(await log.read('t1')).toHaveLength(0);
    await tick();
    const events = (await log.read('t1')).map((s) => s.event);
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.CUSTOM,
      EventType.CUSTOM,
      EventType.RUN_FINISHED,
    ]);
    expect(events[1]).toMatchObject({ name: 'pi.composer', value: hello });
    expect(events[2]).toMatchObject({ name: 'pi.composer', value: { id: 'ask' } });
    expect(await log.lastRun('t1')).toBeUndefined();
  });

  it('does not write the same registration again, but writes a changed one and a removal', async () => {
    const { log, runner, sessions } = await registerActions();
    await tick();
    sessions.register(hello);
    await tick();
    expect(await log.read('t1')).toHaveLength(4);
    sessions.register({ ...hello, label: 'Greet' });
    await tick();
    expect(await log.read('t1')).toHaveLength(7);
    sessions.register({ op: 'remove', id: 'hello' });
    sessions.register({ op: 'remove', id: 'hello' });
    await tick();
    expect(await log.read('t1')).toHaveLength(10);
    expect([...(await runner.composerState('t1')).keys()]).toEqual(['ask']);
  });
});

describe('PiAgentRunner.followTurn (a turn pi started by itself)', () => {
  /** An open session whose events a test emits by hand; `startTurn` is what pi does when an extension starts a turn in an idle thread. */
  class TurnSessions extends FakeSessions {
    private turnStarted: ((threadId: string) => void) | undefined;
    private listeners: ((event: unknown) => void)[] = [];
    private settle: (() => void) | undefined;
    prompting: Promise<void> | undefined;
    override onTurnStarted(listener: (threadId: string) => void): () => void {
      this.turnStarted = listener;
      return () => undefined;
    }
    subscribe(_threadId: string, listener: (event: unknown) => void): () => void {
      this.listeners.push(listener);
      return () => undefined;
    }
    onUiEvent() {
      return () => undefined;
    }
    onDialogRequested() {
      return () => undefined;
    }
    markDialogsReported() {
      return undefined;
    }
    takeAbortedWhileWaiting() {
      return false;
    }
    whenPromptDone() {
      return this.prompting;
    }
    stats() {
      return { model: { provider: 'p', id: 'm', name: 'm' }, thinkingLevel: 'off' };
    }
    startTurn(): void {
      this.prompting = new Promise<void>((resolve) => (this.settle = resolve));
      this.streaming = true;
      this.turnStarted?.('t1');
    }
    emit(event: Record<string, unknown>): void {
      for (const listener of [...this.listeners]) listener(event);
      if (event['type'] === 'agent_settled') {
        this.streaming = false;
        this.settle?.();
        this.prompting = undefined;
      }
    }
  }

  async function setup() {
    const { dir, sessions, log, runner } = await setupRunner(new TurnSessions());
    const agent = new PiAgent(sessions as unknown as PiSessionService, {
      defaultCwd: dir,
      threads: {} as never,
      carry: new Map(),
      relayMcp: async () => undefined,
    });
    const followAgent = vi.fn(() => agent.clone());
    runner.useAgent(followAgent);
    return { log, sessions, runner, followAgent };
  }
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

  it('opens a run of its own that streams the turn live, is replayed by connect() and releases the lock when pi settles', async () => {
    const { log, sessions, runner } = await setup();
    sessions.startTurn();
    await vi.waitFor(async () =>
      expect(await log.lastRun('t1')).toMatchObject({ runId: expect.stringMatching(/^turn-/), status: 'running' }),
    );
    expect(await runner.isRunning({ threadId: 't1' } as never)).toBe(true);
    // Wait for this subscription to see the run before emitting deltas that are compacted when it settles.
    let attached = false;
    const live = firstValueFrom(
      runner.connect({ threadId: 't1', agent: {} as never, headers: {} } as never).pipe(
        tap((event) => {
          if (event.type === EventType.RUN_STARTED) attached = true;
        }),
        toArray(),
      ),
    );
    await vi.waitFor(() => expect(attached).toBe(true));
    sessions.emit({ type: 'message_end', message: { role: 'user', content: 'From the extension' } });
    sessions.emit({ type: 'message_start', message: { role: 'assistant', provider: 'p', model: 'm' } });
    sessions.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } });
    sessions.emit({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello' },
    });
    sessions.emit({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: 'Hello' },
    });
    sessions.emit({
      type: 'message_end',
      message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Hello' }] },
    });
    sessions.emit({ type: 'agent_settled', aborted: false });
    await flush();
    const events = await live;
    const runs = (await log.read('t1')).map((row) => row.runId);
    expect(new Set(runs).size).toBe(1);
    expect(runs[0]).toMatch(/^turn-/);
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining([EventType.RUN_STARTED, EventType.TEXT_MESSAGE_CONTENT, EventType.RUN_FINISHED]),
    );
    // The placed message streams as the run's first message; the client has nothing of it beforehand.
    expect(
      events.filter((e) => e.type === EventType.TEXT_MESSAGE_START).map((e) => (e as unknown as { role: string }).role),
    ).toEqual(['user', 'assistant']);
    expect(await log.lastRun('t1')).toMatchObject({ status: 'finished' });
    expect(await runner.isRunning({ threadId: 't1' } as never)).toBe(false);
  });

  it('follows a turn that starts while the previous run is still ending, once that run is over', async () => {
    const { log, sessions, runner } = await setup();
    // Run r1 is ending (its agent has not sent the terminal yet) when pi starts the next turn by itself.
    let finishR1: () => void = () => undefined;
    const agent = {
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          subscriber.next({ type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
          finishR1 = () => {
            subscriber.next({
              type: EventType.RUN_FINISHED,
              threadId: 't1',
              runId: 'r1',
              outcome: { type: 'success' },
            } as BaseEvent);
            subscriber.complete();
          };
        }),
    };
    runner
      .run({
        threadId: 't1',
        agent: agent as never,
        input: { threadId: 't1', runId: 'r1', messages: [], tools: [], state: {}, context: [] },
      } as never)
      .subscribe({ error: () => undefined });
    sessions.startTurn();
    await vi.waitFor(async () =>
      expect(new Set((await log.read('t1')).map((row) => row.runId))).toEqual(new Set(['r1'])),
    );
    finishR1();
    // pi is still in the turn: it gets a run of its own, which streams it and ends when pi settles.
    await vi.waitFor(async () =>
      expect(await log.lastRun('t1')).toMatchObject({ runId: expect.stringMatching(/^turn-/), status: 'running' }),
    );
    sessions.emit({ type: 'message_start', message: { role: 'assistant', provider: 'p', model: 'm' } });
    sessions.emit({
      type: 'message_end',
      message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Forwarded to you.' }] },
    });
    sessions.emit({ type: 'agent_settled', aborted: false });
    await vi.waitFor(async () =>
      expect(await log.lastRun('t1')).toMatchObject({ runId: expect.stringMatching(/^turn-/), status: 'finished' }),
    );
    const runs = [...new Set((await log.read('t1')).map((row) => row.runId))];
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatch(/^turn-/);
  });

  it('replays a complete Pi turn that landed after the last snapshot while the runner was still finishing', async () => {
    const { log, sessions, runner } = await setup();
    // The first snapshot ends at a1. Pi can start and settle another turn before
    // the runner has compacted that snapshot and released its in-memory lock.
    const unsubscribe = log.onRunChange((threadId, change) => {
      if (threadId !== 't1' || change !== 'end') return;
      unsubscribe();
      sessions.startTurn();
      sessions.leaf = 'a2';
      sessions.emit({ type: 'agent_settled', aborted: false });
    });
    const ids = { threadId: 't1', runId: 'r1' };
    const agent = {
      run: () =>
        of({ type: EventType.RUN_STARTED, ...ids } as BaseEvent, { type: EventType.RUN_FINISHED, ...ids } as BaseEvent),
    };
    await firstValueFrom(
      runner
        .run({
          threadId: 't1',
          agent: agent as never,
          input: { ...ids, messages: [], tools: [], state: {}, context: [] },
        } as never)
        .pipe(toArray()),
    );

    await vi.waitFor(async () => {
      const replay = await firstValueFrom(runner.connect({ threadId: 't1' }).pipe(toArray()));
      expect(replay.filter((event) => event.type === EventType.MESSAGES_SNAPSHOT).at(-1)).toMatchObject({
        messages: [{ id: 'u1' }, { id: 'a1' }, { id: 'u2' }, { id: 'a2' }],
      });
    });
  });

  it('does not follow afterwards a turn the run itself carried to the end', async () => {
    const { log, sessions, runner, followAgent } = await setup();
    const ids = { threadId: 't1', runId: 'r1' };
    const agent = {
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          subscriber.next({ type: EventType.RUN_STARTED, ...ids } as BaseEvent);
          // The turn settles while r1 holds the lock, before its final snapshot.
          sessions.startTurn();
          sessions.emit({ type: 'agent_settled', aborted: false });
          subscriber.next({ type: EventType.RUN_FINISHED, ...ids, outcome: { type: 'success' } } as BaseEvent);
          subscriber.complete();
        }),
    };
    await firstValueFrom(
      runner
        .run({
          threadId: 't1',
          agent: agent as never,
          input: { ...ids, messages: [], tools: [], state: {}, context: [] },
        } as never)
        .pipe(toArray()),
    );
    expect(await log.lastRun('t1')).toMatchObject({ runId: 'r1', status: 'finished' });
    expect([...new Set((await log.read('t1')).map((row) => row.runId))]).toEqual(['r1']);
    expect(followAgent).not.toHaveBeenCalled();
  });

  it('leaves a thread alone while one of its own runs is going', async () => {
    const { log, sessions, runner } = await setup();
    const agent = {
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          subscriber.next({ type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
        }),
    };
    runner
      .run({
        threadId: 't1',
        agent: agent as never,
        input: { threadId: 't1', runId: 'r1', messages: [], tools: [], state: {}, context: [] },
      } as never)
      .subscribe();
    sessions.startTurn();
    await vi.waitFor(async () => expect(await log.lastRun('t1')).toMatchObject({ runId: 'r1' }));
    await flush();
    expect((await log.read('t1')).map((row) => row.runId)).toEqual(['r1']);
  });
});

describe('composerChanges', () => {
  const state = new Map<string, ComposerRegistration>([['a', { op: 'suggestion', id: 'a', title: 'Ask', text: 'hi' }]]);
  it('is false for the same registration or a removal of an unknown id', async () => {
    expect(composerChanges(state, { op: 'suggestion', id: 'a', title: 'Ask', text: 'hi' })).toBe(false);
    expect(composerChanges(state, { op: 'remove', id: 'zzz' })).toBe(false);
  });
  it('is true for a new, a changed and a removed id', async () => {
    expect(composerChanges(state, { op: 'suggestion', id: 'b', title: 'Ask', text: 'hi' })).toBe(true);
    expect(composerChanges(state, { op: 'suggestion', id: 'a', title: 'Ask', text: 'hi', send: true })).toBe(true);
    expect(composerChanges(state, { op: 'remove', id: 'a' })).toBe(true);
  });
});
