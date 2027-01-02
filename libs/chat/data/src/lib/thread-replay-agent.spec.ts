import { type BaseEvent, type Message, EventType } from '@ag-ui/client';
import {
  REPLAY_CURSOR_HEADER,
  THREAD_HYDRATION_HEADER,
  THREAD_HYDRATION_EVENT,
  type ThreadHydration,
} from '@pi-kit/protocol';
import { InterruptController } from '@copilotkit/angular';
import { CopilotKitCore } from '@copilotkit/core';
import { type CachedThreadReplay } from './thread-replay-cache.store';
import { ThreadReplayAgent, RunRejoin } from '@pi-kit/agent-client';

describe('ThreadReplayAgent', () => {
  const response = (events: unknown[]) =>
    new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  const replay = (reset: boolean, running?: boolean) => ({
    type: 'CUSTOM',
    name: 'pi.replay',
    value: { reset, running },
  });
  const snapshot = (messages: Message[] = [], state = {}): ThreadHydration<Message> => ({
    messages,
    state,
    composers: [],
    view: {
      thinkTimes: {},
      queue: { steering: [], followUp: [] },
      compacting: false,
      retry: undefined,
      runError: undefined,
      lastAborted: false,
      statuses: {},
      liveContextTokens: undefined,
    },
  });
  const partialTool: Message = {
    id: 'a1',
    role: 'assistant',
    toolCalls: [{ id: 'c1', type: 'function', function: { name: 'write', arguments: '{"path":"a"' } }],
  };
  const setup = () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const entries = new Map<string, CachedThreadReplay>();
    const agent = new ThreadReplayAgent({
      agentId: 'pi',
      runtimeUrl: 'http://backend/api/copilotkit',
      runtimeMode: 'sse',
      transport: 'rest',
      fetch,
    });
    agent.cache = {
      get: (id) => entries.get(id),
      forget: (id) => {
        entries.delete(id);
      },
      record: (id, value) => {
        entries.set(id, { ...value, visitedAt: Date.now() });
      },
    };
    agent.threadId = 't1';
    const connect = (...events: unknown[]) => {
      fetch.mockResolvedValueOnce(response(events));
      return agent.connectAgent();
    };
    return { agent, fetch, entries, connect };
  };

  it('parks unseen runs until idle, including completions delivered while already busy', () => {
    const tracker = new RunRejoin();
    tracker.started('current');
    tracker.announce('next');
    tracker.announce('current');
    expect(tracker.take()).toBe('next');
    expect(tracker.take()).toBeUndefined();
    tracker.announce('next');
    tracker.started('next');
    expect(tracker.take()).toBeUndefined();
  });

  it('does not inject checkpoint events for uncached clients', async () => {
    const { agent, connect } = setup();
    agent.cache = undefined;
    const custom = vi.fn();
    agent.subscribe({ onCustomEvent: custom });
    await connect({ type: 'MESSAGES_SNAPSHOT', messages: [], metadata: { piKitReplayCursor: 'g:1' } });
    expect(custom).not.toHaveBeenCalled();
  });

  it('rejects invalid hydration before preparing the renderer cache', async () => {
    const { agent, connect } = setup();
    const prepare = vi.fn();
    if (agent.cache) agent.cache.prepare = prepare;
    await expect(connect({ type: 'CUSTOM', name: THREAD_HYDRATION_EVENT, value: { messages: [] } })).rejects.toThrow();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('restores cached messages once and applies only the server delta with its matching cursor', async () => {
    const { agent, fetch, entries, connect } = setup();
    await connect(replay(true), {
      type: 'MESSAGES_SNAPSHOT',
      messages: [{ id: 'a1', role: 'assistant', content: 'hel' }],
      metadata: { piKitReplayCursor: 'g:1' },
    });
    expect(entries.get('t1')?.cursor).toBe('g:1');
    expect(entries.get('t1')?.messages[0].content).toBe('hel');
    agent.setMessages([]); // CopilotKit's normal navigation reset.
    await connect(replay(false), {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'a1',
      delta: 'lo',
      metadata: { piKitReplayCursor: 'g:2' },
    });
    expect(agent.messages[0].content).toBe('hello');
    expect(entries.get('t1')?.messages[0].content).toBe('hello');
    expect(entries.get('t1')?.cursor).toBe('g:2');
    const init = fetch.mock.calls[1][1] as RequestInit;
    expect(new Headers(init.headers).get(REPLAY_CURSOR_HEADER)).toBe('g:1');
    expect(JSON.parse(init.body as string).messages).toEqual([]);
  });

  it('marks a running raw replay ready at its first checkpoint', async () => {
    const { agent, entries, connect } = setup();
    const ready = vi.fn();
    agent.cache = { get: (id) => entries.get(id), forget: () => undefined, record: () => undefined, ready };
    await connect(
      replay(true, true),
      { type: EventType.RUN_STARTED, threadId: 't1', runId: 'bg-1', metadata: { piKitReplayCursor: 'g:1' } },
      {
        type: 'MESSAGES_SNAPSHOT',
        messages: [{ id: 'u1', role: 'user', content: 'Write the tests.' }],
        metadata: { piKitReplayCursor: 'g:2' },
      },
      { type: EventType.RUN_FINISHED, threadId: 't1', runId: 'bg-1', metadata: { piKitReplayCursor: 'g:3' } },
    );
    expect(ready).toHaveBeenCalledTimes(1);
    expect(ready).toHaveBeenCalledWith('t1');
    // An idle one is not: its stream completes, which is what settles it.
    ready.mockClear();
    agent.setMessages([]);
    await connect(replay(true, false), {
      type: 'MESSAGES_SNAPSHOT',
      messages: [],
      metadata: { piKitReplayCursor: 'g:4' },
    });
    expect(ready).not.toHaveBeenCalled();
  });

  it('keeps the cached snapshot when the delta is empty and replaces it on a server reset', async () => {
    const { agent, entries, connect } = setup();
    entries.set('t1', {
      cursor: 'g:5',
      messages: [{ id: 'old', role: 'user', content: 'old branch' }],
      state: {},
      interrupts: [],
      visitedAt: Date.now(),
    });
    await connect(replay(false));
    expect(agent.messages[0].id).toBe('old');
    await connect(replay(true), {
      type: 'MESSAGES_SNAPSHOT',
      messages: [{ id: 'new', role: 'user', content: 'new branch' }],
      metadata: { piKitReplayCursor: 'h:1' },
    });
    expect(agent.messages.map((m) => m.id)).toEqual(['new']);
    expect(entries.get('t1')?.cursor).toBe('h:1');
  });

  it('checkpoints real run events after applying them, including the terminal event', async () => {
    const { agent, fetch, entries } = setup();
    const events = [
      { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1', metadata: { piKitReplayCursor: 'g:1' } },
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: 'a1',
        role: 'assistant',
        metadata: { piKitReplayCursor: 'g:2' },
      },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'a1', delta: 'done', metadata: { piKitReplayCursor: 'g:3' } },
      { type: EventType.TEXT_MESSAGE_END, messageId: 'a1', metadata: { piKitReplayCursor: 'g:4' } },
      {
        type: EventType.RUN_FINISHED,
        threadId: 't1',
        runId: 'r1',
        outcome: { type: 'success' },
        metadata: { piKitReplayCursor: 'g:5' },
      },
    ] as BaseEvent[];
    fetch.mockResolvedValueOnce(response(events));
    await agent.runAgent();
    expect(entries.get('t1')?.cursor).toBe('g:5');
    expect((entries.get('t1')?.messages as Message[])[0].content).toBe('done');
  });

  it('continues a partially received tool argument from the cached buffer exactly once', async () => {
    const { agent, entries, connect } = setup();
    entries.set('t1', {
      cursor: 'g:2',
      messages: [partialTool],
      state: {},
      interrupts: [],
      visitedAt: Date.now(),
    });
    await connect(
      replay(false),
      { type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: '}', metadata: { piKitReplayCursor: 'g:3' } },
      { type: 'TOOL_CALL_END', toolCallId: 'c1', metadata: { piKitReplayCursor: 'g:4' } },
    );
    expect(agent.messages[0]).toMatchObject({ toolCalls: [{ function: { arguments: '{"path":"a"}' } }] });
    expect(entries.get('t1')?.cursor).toBe('g:4');
  });

  it('hydrates a cold agent without replaying historical tool chunks, then applies only a new live delta', async () => {
    const { agent, fetch, entries, connect } = setup();
    const toolArgs = vi.fn();
    let prepared = false;
    const prepare = vi.fn(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      prepared = true;
    });
    if (agent.cache) agent.cache.prepare = prepare;
    agent.subscribe({
      onToolCallArgsEvent: (event) => {
        expect(prepared).toBe(true);
        toolArgs(event);
      },
    });
    const hydrated = snapshot([partialTool], { done: false });
    await connect(
      replay(true),
      { type: 'RUN_STARTED', threadId: 't1', runId: 'r1' },
      { type: 'CUSTOM', name: THREAD_HYDRATION_EVENT, value: hydrated, metadata: { piKitReplayCursor: 'g:20' } },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: '}', metadata: { piKitReplayCursor: 'g:21' } },
    );
    expect(prepare).toHaveBeenCalledWith('t1', hydrated.messages);
    expect(toolArgs).toHaveBeenCalledTimes(1);
    expect(agent.messages[0]).toMatchObject({ toolCalls: [{ function: { arguments: '{"path":"a"}' } }] });
    expect(agent.state).toEqual({ done: false });
    expect(entries.get('t1')?.cursor).toBe('g:21');
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get(THREAD_HYDRATION_HEADER)).toBe('1');
  });

  it('restores a pending question on cold hydration and again after a cache-only reconnect', async () => {
    const { agent, entries, connect } = setup();
    const controller = new InterruptController(async () => ({ result: undefined, newMessages: [] }));
    controller.connect(agent);
    const run = { threadId: 't1', runId: 'r1' };
    const metadata = { piKitReplayCursor: 'g:5' };
    const interrupts = [{ id: 'ask', reason: 'pi.ui.confirm', message: 'Continue?' }];
    try {
      await connect(
        { type: 'RUN_STARTED', ...run },
        { type: 'CUSTOM', name: THREAD_HYDRATION_EVENT, value: snapshot(), metadata },
        { type: 'RUN_FINISHED', ...run, outcome: { type: 'interrupt', interrupts }, metadata },
      );
      expect(controller.interrupts().map((i) => i.id)).toEqual(['ask']);
      expect(entries.get('t1')?.interrupts).toMatchObject(interrupts);
    } finally {
      controller.destroy();
    }
    const resumed = setup();
    resumed.entries.set('t1', entries.get('t1')!);
    const pending = new InterruptController(async () => ({ result: undefined, newMessages: [] }));
    pending.connect(resumed.agent);
    try {
      await resumed.connect(replay(false));
      expect(pending.interrupts().map((i) => i.id)).toEqual(['ask']);
    } finally {
      pending.destroy();
    }
  });

  it('keeps the hydration agent after real runtime discovery and registry refresh', async () => {
    const { agent } = setup();
    const runtimeFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          version: '1',
          mode: 'sse',
          agents: { pi: { description: 'Pi' } },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', runtimeFetch);
    const core = new CopilotKitCore({
      runtimeUrl: 'http://backend/api/copilotkit',
      runtimeTransport: 'rest',
      agents__unsafe_dev_only: { pi: agent },
    });
    try {
      await vi.waitFor(() => expect(core.runtimeConnectionStatus).toBe('connected'));
      expect(core.getAgent('pi')).toBe(agent);
      core.setAgents__unsafe_dev_only({ pi: agent });
      expect(core.getAgent('pi')).toBe(agent);
    } finally {
      core.setRuntimeUrl(undefined);
      vi.unstubAllGlobals();
    }
  });
});
