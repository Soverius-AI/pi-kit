import '../app/telemetry-off';
import { type BaseEvent, EventType } from '@ag-ui/core';
import { PROMPT_ACCEPTED_METADATA } from '@pi-kit/protocol';
import { firstValueFrom, of, toArray } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { promptAccepted } from './run-input';
import { setupEngineHost } from './testing/engine-host.testing';
import { FakeSessions, setupRunner } from './testing/pi-runner.testing';

vi.mock('node:child_process', async (original) =>
  (await import('./testing/acp-process.testing')).spawnFixtureAgent(original),
);

/** What each event says about the message the host took, leaving out the events that say nothing. */
const named = (events: BaseEvent[]) =>
  events.map((event) => event.metadata?.[PROMPT_ACCEPTED_METADATA]).filter((value) => value !== undefined);

describe('the receipt for a prompt in the stored run', () => {
  it('names the prompt of an agent on the start that dispatches it, and nothing when the prompt never left', async () => {
    const host = await setupEngineHost();
    const request = host.request('one');
    const events = await firstValueFrom(host.runner.run(request).pipe(toArray()));
    const { id } = request.input.messages[0];
    const start = events.find((event) => event.type === EventType.RUN_STARTED);
    expect(start).toMatchObject({ input: { messages: [{ id, content: 'one' }] } });
    expect(start?.metadata?.[PROMPT_ACCEPTED_METADATA]).toBe(id);
    expect(named(events)).toEqual([id]);
    expect(named((await host.log.read(host.threadId)).map((stored) => stored.event))).toEqual([id]);

    host.trust.allowsExternalAgent.mockResolvedValueOnce(false);
    const denied = await host.run('two');
    expect(denied[0].type).toBe(EventType.RUN_STARTED);
    expect(denied.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(named(denied)).toEqual([]);
  });

  it('only shows a prompt for pi on the start, and passes on the receipt that pi sends', async () => {
    const { runner } = await setupRunner(new FakeSessions(), { missingFile: true });
    const run = (runId: string, messages: object[], ...sent: BaseEvent[]) => {
      const ids = { threadId: 't1', runId };
      const agent = {
        run: () =>
          of(
            { type: EventType.RUN_STARTED, ...ids } as BaseEvent,
            ...sent,
            { type: EventType.RUN_FINISHED, ...ids } as BaseEvent,
          ),
      };
      const input = { ...ids, messages, tools: [], state: {}, context: [] };
      return firstValueFrom(runner.run({ threadId: 't1', agent, input } as never).pipe(toArray()));
    };
    const prompt = { id: 'm1', role: 'user', content: 'hello' };
    const taken = await run('r1', [prompt], promptAccepted('m1'));
    expect(taken[0]).toMatchObject({ type: EventType.RUN_STARTED, input: { messages: [prompt] } });
    expect(named(taken)).toEqual([false, 'm1']);

    const untaken = await run('r2', [{ ...prompt, id: 'm2' }]);
    expect(named(untaken)).toEqual([false]);
    // A run without a prompt has nothing to wait for.
    expect(named(await run('r3', []))).toEqual([]);
  });
});
