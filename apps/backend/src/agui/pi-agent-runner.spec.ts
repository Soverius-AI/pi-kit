import { type BaseEvent, EventType } from '@ag-ui/client';
import { Observable, Subject, firstValueFrom, of, toArray } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { setupRunner, FakeSessions } from './testing/pi-runner.testing';

describe('PiAgentRunner event order with asynchronous middleware', () => {
  it('holds extension registrations until RUN_STARTED reaches the runner', async () => {
    const { log, sessions, runner } = await setupRunner(new FakeSessions(), { missingFile: true });
    const agent = {
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          sessions.register({ op: 'action', id: 'early', label: 'Early', text: '/early' });
          const timer = setTimeout(() => {
            subscriber.next({ type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
            subscriber.next({ type: EventType.RUN_FINISHED, threadId: 't1', runId: 'r1' } as BaseEvent);
            subscriber.complete();
          }, 100);
          return () => clearTimeout(timer);
        }),
    };
    const events = await firstValueFrom(
      runner
        .run({
          threadId: 't1',
          agent: agent as never,
          input: { threadId: 't1', runId: 'r1', messages: [], tools: [], state: {}, context: [] },
        } as never)
        .pipe(toArray()),
    );
    expect(events[0]).toMatchObject({ type: EventType.RUN_STARTED });
    expect(events[1]).toMatchObject({ type: EventType.CUSTOM, name: 'pi.composer', value: { id: 'early' } });
    expect((await log.read('t1'))[0].event.type).toBe(EventType.RUN_STARTED);
  });
});

describe('PiAgentRunner: the snapshot before a prompt', () => {
  const setup = async () => {
    let taken!: () => void;
    const snapshot = new Promise<void>((resolve) => (taken = resolve));
    const { sessions, log, runner } = await setupRunner(new FakeSessions(), { missingFile: true, snapshot });
    const input = (runId: string, forwardedProps: Record<string, unknown> = {}) =>
      ({ threadId: 't1', runId, messages: [], tools: [], state: {}, context: [], forwardedProps }) as never;
    /** Behaves as PiAgent does: the run starts, and pi gets the prompt once `beforePrompt` allows it. */
    const given: string[] = [];
    const agent = (runId: string) => ({
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          subscriber.next({ type: EventType.RUN_STARTED, threadId: 't1', runId } as BaseEvent);
          void runner.beforePrompt('t1').then((go) => {
            if (go) given.push(runId);
            subscriber.next({
              type: EventType.RUN_FINISHED,
              threadId: 't1',
              runId,
              ...(go ? {} : { result: { aborted: true } }),
            } as BaseEvent);
            subscriber.complete();
          });
        }),
    });
    return { log, runner, input, taken, sessions, given, agent };
  };

  it('hands pi the prompt only once the snapshot of the folder is taken', async () => {
    const { runner, input, taken, given, agent } = await setup();
    const done = firstValueFrom(
      runner.run({ threadId: 't1', agent: agent('r1') as never, input: input('r1') }).pipe(toArray()),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(given).toEqual([]);
    taken();
    expect((await done).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
    expect(given).toEqual(['r1']);
  });

  it('never hands pi the prompt when Stop comes during the wait, and ends the run as stopped', async () => {
    const { log, runner, input, taken, given, agent } = await setup();
    const done = firstValueFrom(
      runner.run({ threadId: 't1', agent: agent('r1') as never, input: input('r1') }).pipe(toArray()),
    );
    await runner.stop({ threadId: 't1', runId: 'r1' } as never);
    taken();
    const events = await done;
    expect(given).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
    expect((await log.lastRun('t1'))?.status).toBe('aborted');
  });

  it('sends a follow-up written during the wait after the prompt it follows, not before it', async () => {
    const { runner, input, taken, given, agent } = await setup();
    const first = firstValueFrom(
      runner.run({ threadId: 't1', agent: agent('r1') as never, input: input('r1') }).pipe(toArray()),
    );
    const second = firstValueFrom(
      runner
        .run({ threadId: 't1', agent: agent('r2') as never, input: input('r2', { streamingBehavior: 'followUp' }) })
        .pipe(toArray()),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(given).toEqual([]);
    taken();
    await Promise.all([first, second]);
    expect(given).toEqual(['r1', 'r2']);
  });

  it('holds a follow-up until pi works on the prompt before it, however long that prompt takes to start', async () => {
    const { runner, input, taken, sessions } = await setup();
    const order: string[] = [];
    let promptGiven!: () => void;
    const prompt = {
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          order.push('prompt-started');
          subscriber.next({ type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
          // The prompt reaches pi only later (the session is opened, skill chips are read first).
          promptGiven = () => {
            sessions.streaming = true;
            order.push('prompt-given');
          };
        }),
    };
    const followUp = {
      run: () => {
        order.push('follow-up');
        return of(
          { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r2' } as BaseEvent,
          { type: EventType.RUN_FINISHED, threadId: 't1', runId: 'r2' } as BaseEvent,
        );
      },
    };
    runner.run({ threadId: 't1', agent: prompt as never, input: input('r1') }).subscribe();
    const queued = firstValueFrom(
      runner
        .run({ threadId: 't1', agent: followUp as never, input: input('r2', { streamingBehavior: 'followUp' }) })
        .pipe(toArray()),
    );
    taken();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(order).toEqual(['prompt-started']);
    promptGiven();
    await queued;
    expect(order).toEqual(['prompt-started', 'prompt-given', 'follow-up']);
  });

  it('makes a follow-up a run of its own when the run it waited for ended without pi working', async () => {
    const { log, runner, input, taken, given, agent } = await setup();
    // The prompt fails while the run prepares the thread: pi never works on it.
    const failed = new Subject<BaseEvent>();
    const failing = {
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          subscriber.next({ type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1' } as BaseEvent);
          return failed.subscribe(subscriber);
        }),
    };
    const first = firstValueFrom(
      runner.run({ threadId: 't1', agent: failing as never, input: input('r1') }).pipe(toArray()),
    );
    const queued = firstValueFrom(
      runner
        .run({ threadId: 't1', agent: agent('r2') as never, input: input('r2', { streamingBehavior: 'followUp' }) })
        .pipe(toArray()),
    );
    await vi.waitFor(() => expect(failed.observed).toBe(true));
    failed.next({ type: EventType.RUN_ERROR, message: 'no model' } as BaseEvent);
    failed.complete();
    await first;
    taken();
    await queued;
    expect(given).toEqual(['r2']);
    expect((await log.runsOf('t1')).map((r) => r.runId)).toEqual(['r1', 'r2']);
  });

  it('drops a follow-up queued behind a run that was stopped before pi got its prompt', async () => {
    const { runner, input, taken, given, agent } = await setup();
    const first = firstValueFrom(
      runner.run({ threadId: 't1', agent: agent('r1') as never, input: input('r1') }).pipe(toArray()),
    );
    const queued = firstValueFrom(
      runner
        .run({ threadId: 't1', agent: agent('r2') as never, input: input('r2', { streamingBehavior: 'followUp' }) })
        .pipe(toArray()),
    );
    await runner.stop({ threadId: 't1', runId: 'r1' } as never);
    taken();
    await first;
    expect((await queued).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
    expect(given).toEqual([]);
  });
});
