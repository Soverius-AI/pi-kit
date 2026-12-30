import { EventType, HttpAgent, type AgentSubscriber } from '@ag-ui/client';
import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CopilotKit, provideCopilotKit } from '@copilotkit/angular';
import {
  acpProvidersOptions,
  composerComplete,
  attendantAccept,
  attendantDismiss,
  composerComposer,
  provideMockApi,
  queueClear,
  queueMerge,
  queuePromote,
  queueQueue,
  queueRemove,
  sessionListCommands,
  sessionModels,
  sessionSetModel,
  sessionStats,
  settingsPatch,
  threadsListFeedback,
  threadsPutFeedback,
} from '@pi-kit/api';
import { CONTEXT_POLICY, HealthStore, ProviderUsageStore, ToastStore, UiStore } from '@pi-kit/data-access';
import type { Command, HarnessOption, ModelList, SessionStats } from '@pi-kit/protocol';
import { AGENT_LIVE_SYNC_RUN, PROMPT_ACCEPTED_METADATA, THREAD_HYDRATION_EVENT } from '@pi-kit/protocol';
import { fakeEventStream, fakeThreads, idleState, thread } from '@pi-kit/testing';
import { ThreadsStore } from '@pi-kit/threads/api';
import { CHAT_AGENT } from './chat-policy';
import { ChatStore } from './chat.store';
import { ThreadReplayCacheStore } from './thread-replay-cache.store';
import { ComposerExtensions } from './composer-extensions';
import { ChatConnectors, ChatTree } from './ports';

const stats = (over: Partial<SessionStats> = {}): SessionStats =>
  ({
    sessionId: 's1',
    model: { provider: 'anthropic', id: 'opus' },
    thinkingLevel: 'off',
    cost: 0,
    tokens: { total: 0 },
    userMessages: 0,
    contextTokens: 1000,
    contextWindow: 10_000,
    ...over,
  }) as unknown as SessionStats;
const models = (): ModelList =>
  ({
    models: [
      { provider: 'anthropic', id: 'opus', levels: ['off', 'high'] },
      { provider: 'anthropic', id: 'sonnet', levels: ['off'] },
    ],
    scope: null,
  }) as unknown as ModelList;
const commands = (): Command[] => [
  { name: 'new', description: 'New thread', kind: 'action', source: 'builtin' } as unknown as Command,
  { name: 'compact', description: 'Compact', kind: 'action', source: 'builtin' } as unknown as Command,
];
const withSkills = (): Command[] => [
  ...commands(),
  {
    name: 'skill:alpha',
    description: 'Say alpha',
    kind: 'prompt',
    source: 'skill',
    origin: 'project',
  } as unknown as Command,
  {
    name: 'skill:beta',
    description: 'Say beta',
    kind: 'prompt',
    source: 'skill',
    origin: 'user',
  } as unknown as Command,
  { name: 'review', description: 'Review', kind: 'prompt', source: 'prompt', origin: 'user' } as unknown as Command,
];
/** The metadata by which a host names the message it took. `false`: its start only shows the message. */
const named = (message: string | false | undefined) => ({ [PROMPT_ACCEPTED_METADATA]: message });
/** What the host answers to a queued message that pi took. */
const queued = (message: { id: string }) =>
  new Response(
    [
      { type: EventType.RUN_STARTED },
      { type: EventType.CUSTOM, name: 'pi.accepted', value: {}, metadata: named(message.id) },
      { type: EventType.RUN_FINISHED },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );

describe('ChatStore', () => {
  const api = {
    stats: vi.fn(async (id: string) => (void id, stats())),
    models: vi.fn(async (id: string) => (void id, models())),
    commands: vi.fn(async (id: string) => (void id, commands())),
    agentOptions: vi.fn(async (id: string): Promise<HarnessOption[]> => (void id, [])),
    feedback: vi.fn(async (id: string) => (void id, [])),
    rate: vi.fn(
      async (id: string, message: string, rating: string | null) => (
        void [id, message, rating],
        [{ messageId: message, rating }]
      ),
    ),
    setModel: vi.fn(async (id: string, change: unknown) => (void [id, change], stats({ thinkingLevel: 'high' }))),
    setPinnedModels: vi.fn(async (patterns: string[] | null) => void patterns),
    composer: vi.fn(async (id: string) => (void id, [])),
    complete: vi.fn(),
    acceptFollowUp: vi.fn(async (): Promise<void> => undefined),
    dismissFollowUp: vi.fn(async () => undefined),
    queue: vi.fn(async (_thread: string, message: { id: string }): Promise<Response | undefined> => queued(message)),
    queueSnapshot: vi.fn(async (id: string) => (void id, { steering: ['a'], followUp: ['b'] })),
    promoteQueued: vi.fn(
      async (id: string, target: unknown) => (void [id, target], { steering: ['a', 'b'], followUp: [] }),
    ),
    removeQueued: vi.fn(async (id: string, target: unknown) => (void [id, target], { steering: ['a'], followUp: [] })),
    mergeQueued: vi.fn(async (id: string) => (void id, { steering: ['a\n\nb'], followUp: [] })),
    clearQueued: vi.fn(async (id: string) => (void id, { steering: [], followUp: [] })),
  };
  let threads: ReturnType<typeof fakeThreads>;

  const make = async () => {
    const chat = TestBed.inject(ChatStore);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    return chat;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    for (const fn of Object.values(api)) fn.mockClear();
    localStorage.clear();
    threads = fakeThreads({ selected: thread('t1') });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideCopilotKit({
          selfManagedAgents: {
            pi: new HttpAgent({ url: 'http://127.0.0.1:1/agent/pi/run' }),
            'pi-bg': new HttpAgent({ url: 'http://127.0.0.1:1/agent/pi-bg/run' }),
          },
        }),
        { provide: ThreadsStore, useValue: threads },
        { provide: HealthStore, useValue: { state: () => 'ok', epoch: () => 0 } },
        { provide: ChatTree, useValue: { branch: () => undefined, refresh: async () => undefined } },
        ...provideMockApi(
          [
            [attendantAccept, api.acceptFollowUp, (o) => [o.path?.['id']]],
            [attendantDismiss, api.dismissFollowUp, (o) => [o.path?.['id']]],
            [sessionStats, api.stats, (o) => [o.path?.['id'], o.signal]],
            [sessionModels, api.models, (o) => [o.query?.['thread'], o.signal]],
            [sessionListCommands, api.commands, (o) => [o.path?.['id'], o.signal]],
            [acpProvidersOptions, api.agentOptions, (o) => [o.path?.['id']]],
            [threadsListFeedback, api.feedback, (o) => [o.path?.['id'], o.signal]],
            [threadsPutFeedback, api.rate, (o) => [o.path?.['id'], o.body?.['messageId'], o.body?.['rating']]],
            [sessionSetModel, api.setModel, (o) => [o.path?.['id'], o.body]],
            [settingsPatch, api.setPinnedModels, (o) => [o.body?.['enabledModels']]],
            [composerComposer, api.composer, (o) => [o.path?.['id'], o.signal]],
            [composerComplete, api.complete, (o) => [o.path?.['id'], o.body?.['text'], o.body?.['cursor'], o.signal]],
            [queueQueue, api.queueSnapshot, (o) => [o.path?.['id']]],
            [queuePromote, api.promoteQueued, (o) => [o.path?.['id'], o.body]],
            [queueRemove, api.removeQueued, (o) => [o.path?.['id'], o.body]],
            [queueMerge, api.mergeQueued, (o) => [o.path?.['id']]],
            [queueClear, api.clearQueued, (o) => [o.path?.['id']]],
          ],
          [],
          [
            [
              /^\/api\/copilotkit\/agent\/pi\/run$/,
              api.queue,
              (_path, body) => {
                const forwarded = body['forwardedProps'] as Record<string, unknown>;
                return [
                  body['threadId'],
                  (body['messages'] as unknown[])[0],
                  forwarded['streamingBehavior'],
                  forwarded['fileRefs'] ?? [],
                  forwarded['skills'] ?? [],
                ];
              },
            ],
          ],
        ),
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  it('lets Freehand ACP use its configured model without a pi-kit model selection', async () => {
    const harness = { kind: 'acp', agentId: 'freehand' } as const;
    threads.open(thread('first', { harness }));
    const chat = await make();
    expect(api.models).not.toHaveBeenCalled();
    expect(api.stats).not.toHaveBeenCalled();
    const run = vi.fn(async () => undefined);
    (chat as unknown as { _copilotKit: { core: { runAgent: unknown } } })._copilotKit.core.runAgent = run;
    chat.setDraft('!read the file');
    expect(chat.shellMode()).toBe(false);
    expect(chat.canSend()).toBe(true);
    await chat.submit();
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ forwardedProps: { harnessOptions: {} } }));
  });

  it('offers a retry while a saved agent choice is refused and drops the error once another one is drafted', async () => {
    const model: HarnessOption = {
      id: 'model',
      name: 'Model',
      category: 'model',
      current: 'saved',
      choices: [
        { id: 'saved', name: 'Saved' },
        { id: 'other', name: 'Other' },
      ],
      error: 'Model refused',
    };
    // Nothing else can be picked here, so only the retry helps.
    const effort: HarnessOption = {
      id: 'effort',
      name: 'Effort',
      category: 'thought_level',
      current: 'high',
      choices: [{ id: 'high', name: 'High' }],
      error: 'Effort refused',
    };
    api.agentOptions.mockResolvedValueOnce([model, effort]).mockResolvedValueOnce([model]);
    threads.open(thread('refused', { harness: { kind: 'acp', agentId: 'codex' } }));
    const chat = await make();
    expect(chat.agentOptions()).toEqual([model, effort]);
    expect(chat.agentOptionsError()).toBe('Model refused');
    chat.selectHarnessOption('model', 'other');
    expect(chat.agentOptions()[0]).toEqual({ ...model, current: 'other', error: undefined });
    expect(chat.agentOptionsError()).toBe('Effort refused');
    chat.retryAgentOptions()!();
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.agentOptions).toHaveBeenCalledTimes(2);
    expect(chat.agentOptions()).toEqual([{ ...model, current: 'other', error: undefined }]);
    expect(chat.agentOptionsError()).toBeUndefined();
    expect(chat.retryAgentOptions()).toBeUndefined();
  });

  it('drops a drafted effort once the agent offers the same option as a permission mode', async () => {
    const model: HarnessOption = {
      id: 'model',
      name: 'Model',
      category: 'model',
      current: 'saved',
      choices: [
        { id: 'saved', name: 'Saved' },
        { id: 'other', name: 'Other' },
      ],
    };
    const native: HarnessOption = {
      id: 'effort.native',
      name: 'Native',
      category: 'thought_level',
      current: 'low-v2',
      choices: [
        { id: 'low-v2', name: 'Low' },
        { id: 'high-v2', name: 'High' },
      ],
    };
    const mode: HarnessOption = { ...native, category: 'mode' };
    const offer = (...harnessOptions: HarnessOption[]) =>
      threads.open(thread('t1', { harness: { kind: 'acp', agentId: 'codex' }, harnessOptions }));
    offer(model, native);
    const chat = await make();
    const { of } = await import('rxjs');
    const run = vi.spyOn(TestBed.inject(CopilotKit).core, 'runAgent');
    vi.spyOn(chat.agent(), 'run').mockImplementationOnce((input) =>
      of(
        { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId, input },
        { type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId },
      ),
    );
    chat.selectHarnessOption('model', 'other');
    chat.selectHarnessOption('effort.native', 'high-v2');
    offer({ ...model }, { ...native });
    expect(chat.harnessChanges()).toEqual({ model: 'other', 'effort.native': 'high-v2' });

    offer(model, mode);
    expect(chat.agentOptions().map((option) => option.current)).toEqual(['other', 'low-v2']);
    chat.setDraft('continue');
    await chat.submit();
    expect(run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        forwardedProps: { harnessOptions: { model: 'other' }, harnessOptionCategories: { model: 'model' } },
      }),
    );

    chat.selectHarnessOption('effort.native', 'high-v2');
    expect(chat.harnessChanges()).toEqual({ 'effort.native': 'high-v2' });
    expect(chat.agentOptions()[1].current).toBe('high-v2');
  });

  it('scopes a draft and pending provider to the thread without waiting for the replay effect', async () => {
    const freehand = thread('one', { harness: { kind: 'acp', agentId: 'freehand' } });
    threads.open(freehand);
    const chat = await make();
    chat.setDraft('only for one', 4);
    chat.selectHarnessOption('model', 'local/gemma');
    threads.open(thread('two'));
    expect(chat.draft()).toBe('');
    expect(chat.caret()).toBe(0);
    expect(chat.caretRequest()).toBeUndefined();
    expect(chat.harnessChanges()).toEqual({});
    expect(chat.canSend()).toBe(false);
    chat.setDraft('only for two', 8);
    threads.open(freehand);
    expect(chat.draft()).toBe('only for one');
    expect(chat.caret()).toBe(4);
    expect(chat.caretRequest()).toBeUndefined();
    expect(chat.harnessChanges()).toEqual({ model: 'local/gemma' });
    threads.open(thread('one', { harness: { kind: 'acp', agentId: 'codex' } }));
    expect(chat.draft()).toBe('only for one');
    expect(chat.harnessChanges()).toEqual({});
    threads.open(thread('two'));
    expect(chat.draft()).toBe('only for two');
    threads.pushStatus({ type: 'gone', id: 'one' });
    threads.open(freehand);
    expect(chat.draft()).toBe('');
    expect(chat.harnessChanges()).toEqual({});
  });

  it('restores attached images only in the originating thread and forgets them on clear', async () => {
    const chat = await make();
    vi.useRealTimers();
    expect(await chat.addImages([new File(['test'], 'private.png', { type: 'image/png' })])).toBe(true);
    threads.open(thread('t2'));
    expect(chat.images()).toEqual([]);
    threads.open(thread('t1'));
    expect(chat.images().map((image) => image.name)).toEqual(['private.png']);
    chat.clearDraft();
    threads.open(thread('t2'));
    threads.open(thread('t1'));
    expect(chat.images()).toEqual([]);
    TestBed.resetTestingModule();
  });

  it('keeps local engine threads read-only in the owner browser, whose relay refuses local engines', async () => {
    vi.stubGlobal('piKit', undefined);
    const meta = document.createElement('meta');
    meta.name = 'pi-kit-connection';
    meta.content = 'owner';
    document.head.append(meta);
    try {
      threads.open(thread('local', { harness: { kind: 'acp', agentId: 'freehand' } }));
      const chat = await make();
      chat.setDraft('hello');
      expect(chat.remoteAgent()).toBe(true);
      expect(chat.canSend()).toBe(false);
      threads.open(thread('acp', { harness: { kind: 'acp', agentId: 'codex' } }));
      TestBed.tick();
      expect(chat.remoteAgent()).toBe(true);
      threads.open(thread('pi'));
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      chat.setDraft('hello');
      expect(chat.remoteAgent()).toBe(false);
      expect(chat.canSend()).toBe(true);
    } finally {
      meta.remove();
      vi.unstubAllGlobals();
    }
  });

  it('loads the stats, the commands and the models of the selected thread', async () => {
    const chat = await make();
    expect(chat.threadId()).toBe('t1');
    expect(api.stats).toHaveBeenCalledWith('t1', expect.any(AbortSignal));
    expect(chat.commands().map((c) => c.name)).toEqual(['new', 'compact']);
    expect(chat.model()).toEqual({ provider: 'anthropic', id: 'opus' });
    expect(chat.contextPercent()).toBe(10);
    expect(chat.canThink()).toBe(true);
  });

  it('shows the load diagnostics redacted, hides a dismissed set and shows a new one for the same session', async () => {
    const token = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    api.stats.mockResolvedValueOnce(
      stats({ diagnostics: [{ level: 'error', message: `Failed to load extension "a.ts": bad key ${token}` }] }),
    );
    const chat = await make();
    expect(chat.diagnostics()).toHaveLength(1);
    expect(chat.diagnostics()[0].level).toBe('error');
    expect(chat.diagnostics()[0].message).toContain('Failed to load extension "a.ts"');
    expect(chat.diagnostics()[0].message).not.toContain(token);
    chat.dismissDiagnostics();
    expect(chat.diagnostics()).toEqual([]);
    api.stats.mockResolvedValueOnce(
      stats({ diagnostics: [{ level: 'error', message: `Failed to load extension "a.ts": bad key ${token}` }] }),
    );
    await chat.refreshStats();
    expect(chat.diagnostics()).toEqual([]);
    api.stats.mockResolvedValueOnce(
      stats({ diagnostics: [{ level: 'warning', message: 'Extension package "b": deprecated' }] }),
    );
    await chat.refreshStats();
    expect(chat.diagnostics()).toEqual([{ level: 'warning', message: 'Extension package "b": deprecated' }]);
  });

  it('renders the cached signal-store transcript while the agent is reset for synchronization', async () => {
    const chat = await make();
    const cache = TestBed.inject(ThreadReplayCacheStore);
    const messages = [{ id: 'cached', role: 'assistant' as const, content: 'Already rendered' }];
    cache.record('t1', { cursor: 'g:1', messages, state: {}, interrupts: [] });
    chat.requestStarted();
    chat.agent().setMessages([]);
    TestBed.tick();
    expect(chat.messages()).toBe(messages);
    expect(chat.transcriptMessages()[0].content).toBe('Already rendered');
    chat.requestDone();
    chat.agent().setMessages([{ id: 'optimistic', role: 'user', content: 'My next message' }]);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.messages()[0].content).toBe('My next message');
  });

  it('connects again when the status channel says the open thread runs and nothing here follows a run, even for a turn too short to show as an edge', async () => {
    const chat = await make();
    chat.requestDone(); // the replay of the thread is complete
    let turn = 0;
    const running = (id: string, activity: 'running' | 'idle', run = `turn-${++turn}`) =>
      threads.pushStatus({
        type: 'state',
        id,
        state: { ...thread(id).state, activity, ...(activity === 'running' ? { run } : {}) },
      });
    const before = chat.reconnects();
    running('t1', 'running');
    expect(chat.reconnects()).toBe(before + 1);
    TestBed.tick(); // the replay opened
    // A turn of a few milliseconds: "running" and "idle" in one tick, each push counts by itself.
    running('t1', 'idle');
    chat.requestDone();
    running('t1', 'running');
    running('t1', 'idle');
    expect(chat.reconnects()).toBe(before + 2);
    TestBed.tick();
    // Another thread's run is not this transcript's business, and a run this transcript saw start (its own, or one joined) is no news.
    chat.requestDone();
    running('t2', 'running');
    (chat as unknown as { _internal: { seenRuns: Set<string> } })._internal.seenRuns.add('turn-own');
    running('t1', 'running', 'turn-own');
    expect(chat.reconnects()).toBe(before + 2);
    // Announced while a replay is still going: joined once that replay is over, not twice.
    running('t1', 'running');
    expect(chat.reconnects()).toBe(before + 3);
    TestBed.tick();
    running('t1', 'running');
    expect(chat.reconnects()).toBe(before + 3);
    (chat as unknown as { _copilotKit: { core: { connectAgent: unknown } } })._copilotKit.core.connectAgent =
      async () => undefined;
    chat.reconnect();
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.reconnects()).toBe(before + 5);
  });

  it('joins a run the status channel announces while another run is going here once that one is over, unless it was that one', async () => {
    const chat = await make();
    chat.requestDone();
    // A run's lifecycle as the agent reports it to its subscribers (CopilotKit's agent store among them).
    const agent = chat.agent() as unknown as {
      isRunning: boolean;
      subscribers: Record<string, ((params: unknown) => void) | undefined>[];
    };
    const runningHere = (value: boolean): void => {
      agent.isRunning = value;
      for (const subscriber of agent.subscribers)
        subscriber[value ? 'onRunInitialized' : 'onRunFinalized']?.({ agent, messages: [], state: {}, input: {} });
      TestBed.tick();
    };
    const announce = (run: string, activity: 'running' | 'waiting') =>
      threads.pushStatus({ type: 'state', id: 't1', state: { ...thread('t1').state, activity, run } });
    const before = chat.reconnects();
    // The next turn starts before this transcript saw the last one end: not joined yet, but once the run here is over.
    runningHere(true);
    announce('turn-next', 'waiting');
    expect(chat.reconnects()).toBe(before);
    runningHere(false);
    expect(chat.reconnects()).toBe(before + 1);
    // Announced during a run that turns out to be that very run (its push came before its RUN_STARTED): nothing to join.
    chat.requestDone();
    runningHere(true);
    announce('turn-own', 'running');
    (chat as unknown as { _internal: { seenRuns: Set<string> } })._internal.seenRuns.add('turn-own');
    runningHere(false);
    expect(chat.reconnects()).toBe(before + 1);
    // A very fast report can finish before the status worker reads the row. Only the completed id reaches us.
    const completed = (lastRunId: string) =>
      threads.pushStatus({ type: 'state', id: 't1', state: { ...thread('t1').state, activity: 'idle', lastRunId } });
    completed('turn-own');
    expect(chat.reconnects()).toBe(before + 1);
    completed('report');
    expect(chat.reconnects()).toBe(before + 2);
    chat.requestDone();
    completed('report');
    expect(chat.reconnects()).toBe(before + 2);
  });

  it('never shows a live-state sync run or a sync reconnect as busy, and keeps what the last real run left', async () => {
    const subscribe = vi.spyOn(HttpAgent.prototype, 'subscribe');
    try {
      const chat = await make();
      chat.requestDone();
      const ours = subscribe.mock.calls
        .map(([value]) => value)
        .find(
          (value): value is AgentSubscriber =>
            !!value && typeof value === 'object' && 'onSubagentStartedEvent' in value && 'onRunFinishedEvent' in value,
        )!;
      const agent = chat.agent() as unknown as {
        isRunning: boolean;
        subscribers: Record<string, ((params: unknown) => void) | undefined>[];
      };
      const lifecycle = (hook: 'onRunInitialized' | 'onRunFinalized'): void => {
        agent.isRunning = hook === 'onRunInitialized';
        for (const subscriber of agent.subscribers) subscriber[hook]?.({ agent, messages: [], state: {}, input: {} });
        TestBed.tick();
      };
      const started = (runId: string): void => {
        ours.onRunStartedEvent?.({ event: { type: 'RUN_STARTED', threadId: 't1', runId } } as never);
        TestBed.tick();
      };
      chat.setRunError({ message: 'model failed' });
      lifecycle('onRunInitialized');
      started(`${AGENT_LIVE_SYNC_RUN}7`);
      expect(chat.running()).toBe(false);
      expect(chat.runError()).toEqual({ message: 'model failed' });
      ours.onRunFinishedEvent?.({
        event: { type: 'RUN_FINISHED', threadId: 't1', runId: `${AGENT_LIVE_SYNC_RUN}7` },
      } as never);
      expect(chat.running()).toBe(false);
      started('turn-8');
      expect(chat.running()).toBe(true);
      lifecycle('onRunFinalized');

      let close!: () => void;
      (chat as unknown as { _copilotKit: { core: { connectAgent: unknown } } })._copilotKit.core.connectAgent = () =>
        new Promise<void>((resolve) => (close = resolve));
      chat.reconnect({ sync: true });
      TestBed.tick();
      lifecycle('onRunInitialized');
      expect(chat.running()).toBe(false);
      expect(chat.connecting()).toBe(false);
      started(`${AGENT_LIVE_SYNC_RUN}9`);
      expect(chat.running()).toBe(false);
      started('turn-10');
      expect(chat.running()).toBe(true);
      lifecycle('onRunFinalized');
      close();
      await vi.advanceTimersByTimeAsync(0);

      chat.reconnect();
      TestBed.tick();
      lifecycle('onRunInitialized');
      expect(chat.running()).toBe(true);
      expect(chat.connecting()).toBe(true);
    } finally {
      subscribe.mockRestore();
    }
  });

  it('regression: replaying an idle thread is not a finished run, so the list, stats and tree are not read again', async () => {
    const subscribe = vi.spyOn(HttpAgent.prototype, 'subscribe');
    try {
      const chat = await make();
      chat.requestDone();
      const ours = subscribe.mock.calls
        .map(([value]) => value)
        .find(
          (value): value is AgentSubscriber =>
            !!value && typeof value === 'object' && 'onSubagentStartedEvent' in value && 'onRunFinishedEvent' in value,
        )!;
      const agent = chat.agent() as unknown as {
        isRunning: boolean;
        subscribers: Record<string, ((params: unknown) => void) | undefined>[];
      };
      const lifecycle = (hook: 'onRunInitialized' | 'onRunFinalized'): void => {
        agent.isRunning = hook === 'onRunInitialized';
        for (const subscriber of agent.subscribers) subscriber[hook]?.({ agent, messages: [], state: {}, input: {} });
        TestBed.tick();
      };
      const replay = (value: { reset: boolean; running: boolean }): void => {
        ours.onCustomEvent?.({ event: { type: 'CUSTOM', name: 'pi.replay', value } } as never);
        TestBed.tick();
      };
      const started = (runId: string): void => {
        ours.onRunStartedEvent?.({ event: { type: 'RUN_STARTED', threadId: 't1', runId } } as never);
        TestBed.tick();
      };
      const ui = TestBed.inject(UiStore);
      threads.refresh.mockClear();
      api.stats.mockClear();
      const stale = ui.treeStale();

      lifecycle('onRunInitialized');
      replay({ reset: true, running: false });
      started('history-1');
      expect(chat.running()).toBe(true);
      lifecycle('onRunFinalized');
      await vi.advanceTimersByTimeAsync(0);
      expect(threads.refresh).not.toHaveBeenCalled();
      expect(api.stats).not.toHaveBeenCalled();
      expect(ui.treeStale()).toBe(stale);

      lifecycle('onRunInitialized');
      started('turn-2');
      lifecycle('onRunFinalized');
      await vi.advanceTimersByTimeAsync(0);
      expect(threads.refresh).toHaveBeenCalledTimes(1);
      expect(api.stats).toHaveBeenCalledWith('t1', expect.any(AbortSignal));
      expect(ui.treeStale()).toBe(stale + 1);

      lifecycle('onRunInitialized');
      replay({ reset: false, running: true });
      started('turn-3');
      lifecycle('onRunFinalized');
      await vi.advanceTimersByTimeAsync(0);
      expect(threads.refresh).toHaveBeenCalledTimes(2);
      expect(ui.treeStale()).toBe(stale + 2);
    } finally {
      subscribe.mockRestore();
    }
  });

  it('remembers the names of the background agents the stream announces', async () => {
    const subscribe = vi.spyOn(HttpAgent.prototype, 'subscribe');
    try {
      const chat = await make();
      const subscriber = subscribe.mock.calls
        .map(([value]) => value)
        .find(
          (value): value is AgentSubscriber =>
            !!value && typeof value === 'object' && 'onSubagentStartedEvent' in value && 'onRunFinishedEvent' in value,
        );
      subscriber?.onSubagentStartedEvent?.({ event: { subagentRunId: '7/spawn', name: 'tester' } } as never);
      subscriber?.onSubagentStartedEvent?.({ event: { subagentRunId: '7/rep-1', name: 'tester' } } as never);
      subscriber?.onSubagentStartedEvent?.({ event: { subagentRunId: '8/spawn', name: 'reviewer' } } as never);
      expect(chat.agentNames()).toEqual({ t1: { '7': 'tester', '8': 'reviewer' } });
      threads.open(thread('t2'));
      TestBed.tick();
      subscriber?.onSubagentStartedEvent?.({ event: { subagentRunId: '9/spawn', name: 'docs' } } as never);
      expect(chat.agentNames()).toEqual({ t1: { '7': 'tester', '8': 'reviewer' }, t2: { '9': 'docs' } });
    } finally {
      subscribe.mockRestore();
    }
  });

  it('marks native browser activity without opening or replacing a panel', async () => {
    const subscribe = vi.spyOn(HttpAgent.prototype, 'subscribe');
    try {
      await make();
      const subscriber = subscribe.mock.calls
        .map(([value]) => value)
        .find(
          (value): value is AgentSubscriber =>
            !!value && typeof value === 'object' && 'onToolCallStartEvent' in value && 'onRunFinishedEvent' in value,
        );
      expect(subscriber?.onToolCallStartEvent).toBeDefined();
      const bus = TestBed.inject(UiStore);
      bus.setPanel('files');
      subscriber?.onToolCallStartEvent?.({ event: { toolCallName: 'bash' } } as never);
      expect(bus.panel()).toBe('files');
      subscriber?.onToolCallStartEvent?.({ event: { toolCallName: 'pi_browser' } } as never);
      expect(bus.panel()).toBe('files');
      expect(bus.hasPreview('t1')).toBe(true);
    } finally {
      subscribe.mockRestore();
    }
  });

  it('asks about a fresh preview publication, treats stale stamps as replay and ignores stale subscriptions', async () => {
    const subscribe = vi.spyOn(HttpAgent.prototype, 'subscribe');
    try {
      await make();
      const subscriber = subscribe.mock.calls
        .map(([value]) => value)
        .find(
          (value): value is AgentSubscriber =>
            !!value && typeof value === 'object' && 'onToolCallStartEvent' in value && 'onCustomEvent' in value,
        );
      const bus = TestBed.inject(UiStore);
      vi.stubGlobal('innerWidth', 1600);
      const setPreview = vi.spyOn(bus, 'setPreview');
      const publish = (timestamp: number | null = Date.now()) =>
        subscriber?.onCustomEvent?.({
          event: {
            name: 'pi.preview',
            ...(timestamp === null ? {} : { timestamp }),
            value: { op: 'set', sourceUrl: 'http://localhost:3000' },
          },
        } as never);
      publish();
      expect(bus.previewFor('t1')?.sourceUrl).toBe('http://localhost:3000');
      expect(bus.panel()).toBeNull();
      expect(bus.previewPrompt()).toBe('t1');
      expect(setPreview).toHaveBeenLastCalledWith('t1', { op: 'set', sourceUrl: 'http://localhost:3000' }, true);
      publish(Date.now() - 60_000);
      expect(setPreview).toHaveBeenLastCalledWith('t1', { op: 'set', sourceUrl: 'http://localhost:3000' }, false);
      publish(null);
      expect(setPreview).toHaveBeenLastCalledWith('t1', { op: 'set', sourceUrl: 'http://localhost:3000' }, false);
      threads.select('t2');
      subscriber?.onToolCallStartEvent?.({ event: { toolCallName: 'pi_browser' } } as never);
      publish();
      expect(bus.hasPreview('t2')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      subscribe.mockRestore();
    }
  });

  it('refreshes Radius credits after a completed run without polling other providers after each run', async () => {
    const refresh = vi.fn(async () => undefined);
    TestBed.overrideProvider(ProviderUsageStore, { useValue: { refresh } });
    const subscribe = vi.spyOn(HttpAgent.prototype, 'subscribe');
    try {
      await make();
      const subscriber = subscribe.mock.calls
        .map(([value]) => value)
        .reverse()
        .find(
          (value): value is AgentSubscriber =>
            !!value &&
            typeof value === 'object' &&
            'onRunFinishedEvent' in value &&
            'onReasoningStartEvent' in value &&
            'onRunFailed' in value,
        );
      expect(subscriber?.onRunFinishedEvent).toBeDefined();
      subscriber?.onRunFinishedEvent?.({ event: { result: {} } } as never);
      expect(refresh).not.toHaveBeenCalled();
      api.stats.mockResolvedValueOnce(
        stats({ model: { provider: 'radius', id: 'balanced' } } as Partial<SessionStats>),
      );
      await TestBed.inject(ChatStore).refreshStats();
      expect(TestBed.inject(ChatStore).model()?.provider).toBe('radius');
      subscriber?.onRunStartedEvent?.({} as never);
      // Choosing a different provider for the next message must not lose the completed Radius run's credit update.
      api.stats.mockResolvedValueOnce(stats());
      await TestBed.inject(ChatStore).refreshStats();
      subscriber?.onRunFinishedEvent?.({ event: { result: {} } } as never);
      expect(refresh).toHaveBeenCalledWith(['radius'], true);
    } finally {
      subscribe.mockRestore();
    }
  });

  it('uses injected context thresholds throughout the composed features', async () => {
    TestBed.overrideProvider(CONTEXT_POLICY, { useValue: { warning: 5, error: 8 } });
    const chat = await make();
    expect(chat.contextLevel()).toBe('error');
    expect(chat.contextNearlyFull()).toBe(true);
  });

  it('the / menu has a group for a connected connector, before the commands, and picking it starts the prompt', async () => {
    TestBed.overrideProvider(ChatConnectors, {
      useValue: {
        menuGroups: () => [
          { server: 'linear', title: 'Linear', line: 'Linear: create issue, search issues…', insert: 'Use Linear to ' },
        ],
      },
    });
    const chat = await make();
    chat.setDraft('/', 1);
    await vi.advanceTimersByTimeAsync(10);
    expect(chat.menuGroups().map((g) => g.title)).toEqual(['Connectors', 'Built in']);
    const item = chat.menuGroups()[0].items[0] as unknown as {
      name: string;
      apply: () => { text: string; caret: number };
    };
    expect(item.name).toBe('Linear: create issue, search issues…');
    expect(item.apply()).toEqual({ text: 'Use Linear to ', caret: 14 });
    // typing narrows it by the vendor's name
    chat.setDraft('/lin', 4);
    await vi.advanceTimersByTimeAsync(10);
    expect(chat.menuGroups().map((g) => g.title)).toEqual(['Connectors']);
  });

  it("regression: a background agent's transcript store leaves the thread's / menu to the thread", async () => {
    TestBed.overrideProvider(ChatConnectors, { useValue: { menuGroups: () => [] } });
    const chat = await make();
    // The Agents panel's transcript: a ChatStore of its own on `pi-bg`, with the agent as its "thread" (agent-transcript.ts).
    const agentScope = createEnvironmentInjector(
      [
        { provide: CHAT_AGENT, useValue: { agentId: 'pi-bg', session: false } },
        { provide: ThreadsStore, useValue: fakeThreads({ selected: thread('agent-1') }) },
        ComposerExtensions,
        ChatStore,
      ],
      TestBed.inject(EnvironmentInjector),
    );
    const agentChat = agentScope.get(ChatStore);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);

    expect(
      TestBed.inject(ComposerExtensions)
        .completionProviders()
        .filter((p) => p.id === 'slash'),
    ).toHaveLength(1);
    chat.setDraft('/', 1);
    await vi.advanceTimersByTimeAsync(10);
    expect(chat.menuGroups().flatMap((g) => g.items.map((i) => i.id))).toEqual(['new', 'compact']);
    // The agent's registry stays empty: its composer offers none of the thread's menus.
    expect(agentScope.get(ComposerExtensions).completionProviders()).toEqual([]);
    agentChat.setDraft('/', 1);
    expect(agentChat.menuOpen()).toBe(false);
    agentScope.destroy();
  });

  it('background-agent preview events never affect the shared UI', async () => {
    await make();
    const subscribe = vi.spyOn(HttpAgent.prototype, 'subscribe');
    const scope = createEnvironmentInjector(
      [
        { provide: CHAT_AGENT, useValue: { agentId: 'pi-bg', session: false } },
        { provide: ThreadsStore, useValue: fakeThreads({ selected: thread('agent-1') }) },
        ComposerExtensions,
        ChatStore,
      ],
      TestBed.inject(EnvironmentInjector),
    );
    try {
      scope.get(ChatStore);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      const subscriber = subscribe.mock.calls
        .map(([value]) => value)
        .find(
          (value): value is AgentSubscriber =>
            !!value && typeof value === 'object' && 'onToolCallStartEvent' in value && 'onCustomEvent' in value,
        );
      expect(subscriber).toBeDefined();
      subscriber?.onToolCallStartEvent?.({ event: { toolCallName: 'pi_browser' } } as never);
      subscriber?.onCustomEvent?.({
        event: { name: 'pi.preview', value: { op: 'set', sourceUrl: 'http://localhost:3000' } },
      } as never);
      const ui = TestBed.inject(UiStore);
      expect(ui.previewThread()).toBe('t1');
      expect(ui.hasPreview('agent-1')).toBe(false);
      expect(ui.hasPreview('t1')).toBe(false);
      expect(ui.panel()).toBeNull();
    } finally {
      scope.destroy();
      subscribe.mockRestore();
    }
  });

  it('the draft, the caret and an inserted @path', async () => {
    const chat = await make();
    chat.setDraft('look at', 7);
    expect(chat.draft()).toBe('look at');
    chat.insertAt('@src/a.ts ');
    expect(chat.draft()).toBe('look at @src/a.ts ');
    expect(chat.fileChips()).toEqual(['src/a.ts']);
    chat.removeFileChip('src/a.ts');
    expect(chat.fileChips()).toEqual([]);
  });

  it('insertText puts a dictated sentence at the caret, with a space only where it touches a word', async () => {
    const chat = await make();
    chat.insertText('  please add a test ');
    expect(chat.draft()).toBe('please add a test');
    expect(chat.caret()).toBe(17);
    chat.insertText('and run it');
    expect(chat.draft()).toBe('please add a test and run it');
    chat.setDraft('fix the bug in ', 15);
    chat.insertText('the parser');
    expect(chat.draft()).toBe('fix the bug in the parser');
    // In the middle of a sentence: spaces on both sides, the caret after the inserted words.
    chat.setDraft('fix the bug', 7);
    chat.insertText('big');
    expect(chat.draft()).toBe('fix the big bug');
    expect(chat.caret()).toBe(11);
    // Nothing to insert is not an edit.
    chat.insertText('   ');
    expect(chat.draft()).toBe('fix the big bug');
  });

  it('commits prepared context to its originating draft only after navigation validation', async () => {
    const chat = await make();
    chat.setDraft('My feedback');
    expect(await chat.addImages([], { threadId: 't1', text: 'stale context', current: () => false })).toBe(false);
    expect(chat.draft()).toBe('My feedback');
    let validate!: (valid: boolean) => void;
    const pending = chat.addImages([], {
      threadId: 't1',
      text: 'old chat context',
      current: () =>
        new Promise<boolean>((resolve) => {
          validate = resolve;
        }),
    });
    threads.open(thread('t2'));
    TestBed.tick();
    chat.setDraft('Second draft');
    validate(true);
    expect(await pending).toBe(false);
    expect(chat.draft()).toBe('Second draft');
    expect(chat.images()).toEqual([]);
    expect(await chat.addImages([], { threadId: 't2', text: 'fresh context', current: () => true })).toBe(true);
    expect(chat.draft()).toContain('fresh context');
  });

  it('attaches a 24 MiB image without an application byte cap', async () => {
    const chat = await make();
    vi.useRealTimers();
    const file = new File([new Uint8Array(24 * 1024 * 1024)], 'large-screenshot.png', { type: 'image/png' });
    expect(await chat.addImages([file])).toBe(true);
    expect(chat.images()).toHaveLength(1);
    expect(chat.images()[0]).toMatchObject({ mimeType: 'image/png', name: 'large-screenshot.png' });
    expect(atob(chat.images()[0].data).length).toBe(file.size);
    TestBed.resetTestingModule();
  });

  it('does not attach a file to a different chat while FileReader is preparing it', async () => {
    const chat = await make();
    // FileReader uses real asynchronous file I/O; this assertion needs no polling-clock control.
    vi.useRealTimers();
    const pending = chat.addImages([new File(['image bytes'], 'preview.png', { type: 'image/png' })]);
    threads.open(thread('t2'));
    TestBed.tick();
    expect(await pending).toBe(false);
    expect(chat.images()).toEqual([]);
    TestBed.resetTestingModule();
  });

  it('say shows a notice that goes away by itself', async () => {
    const chat = await make();
    chat.say('info', 'Done');
    expect(chat.notices().map((n) => n.text)).toEqual(['Done']);
    await vi.advanceTimersByTimeAsync(9100);
    expect(chat.notices()).toEqual([]);
  });

  it('setEffort asks the backend and takes the stats it answers', async () => {
    const chat = await make();
    expect(await chat.setEffort('high')).toBe(true);
    expect(api.setModel).toHaveBeenCalledWith('t1', expect.objectContaining({ thinkingLevel: 'high' }));
    expect(chat.effort()).toBe('high');
  });

  it('the pin on a picker row writes the pinned set in order and reloads the models; a failure is a toast', async () => {
    const list = {
      models: [
        { provider: 'anthropic', id: 'opus' },
        { provider: 'anthropic', id: 'sonnet' },
      ],
      providers: [{ id: 'anthropic', name: 'Anthropic', kind: 'subscription' }],
      pinned: [{ provider: 'anthropic', id: 'opus' }],
    } as unknown as ModelList;
    api.models.mockImplementation(async () => list);
    const chat = await make();
    expect(chat.pinned()).toEqual([{ provider: 'anthropic', id: 'opus' }]);
    expect(chat.modelProviders().map((p) => p.kind)).toEqual(['subscription']);
    api.models.mockClear();
    expect(await chat.togglePinnedModel({ provider: 'anthropic', id: 'sonnet' })).toBe(true);
    expect(api.setPinnedModels).toHaveBeenLastCalledWith(['anthropic/opus', 'anthropic/sonnet']);
    expect(api.models).toHaveBeenCalledTimes(1);
    expect(await chat.togglePinnedModel({ provider: 'anthropic', id: 'opus' })).toBe(true);
    expect(api.setPinnedModels).toHaveBeenLastCalledWith(null);
    api.setPinnedModels.mockRejectedValueOnce(new Error('pi could not save its settings'));
    expect(await chat.togglePinnedModel({ provider: 'anthropic', id: 'sonnet' })).toBe(false);
    expect(TestBed.inject(ToastStore).items().at(-1)?.text).toBe('pi could not save its settings');
    api.models.mockImplementation(async (id: string) => (void id, models()));
  });

  it('a failed model change is a toast', async () => {
    const chat = await make();
    api.setModel.mockRejectedValueOnce(new Error('no key'));
    expect(await chat.chooseModel({ provider: 'anthropic', id: 'sonnet' })).toBe(false);
    expect(TestBed.inject(ToastStore).items().at(-1)?.text).toBe('no key');
  });

  it('rating a message keeps the thumb', async () => {
    const chat = await make();
    await chat.rate('m1', 'up');
    expect(chat.feedback()['m1']).toBe('up');
  });

  it('shows pi’s queue after the replay, steering first', async () => {
    const chat = await make();
    expect(api.queueSnapshot).toHaveBeenCalledWith('t1');
    expect(chat.queueRows()).toEqual([
      { kind: 'steer', index: 0, text: 'a' },
      { kind: 'followUp', index: 0, text: 'b' },
    ]);
  });

  it('queue actions answer with pi’s queue: Steer now, Remove, Merge, Clear all', async () => {
    const chat = await make();
    expect(await chat.steerQueued({ kind: 'followUp', index: 0, text: 'b' })).toBe(true);
    expect(api.promoteQueued).toHaveBeenCalledWith('t1', { kind: 'followUp', index: 0, text: 'b' });
    expect(chat.queue()).toEqual({ steering: ['a', 'b'], followUp: [] });
    await chat.removeQueued({ kind: 'steer', index: 1, text: 'b' });
    expect(chat.queue()).toEqual({ steering: ['a'], followUp: [] });
    await chat.mergeQueued();
    expect(chat.queue().steering).toEqual(['a\n\nb']);
    await chat.clearQueued();
    expect(chat.queueRows()).toEqual([]);
  });

  it('Edit takes the message out of the queue and puts it under what is typed in the composer', async () => {
    const chat = await make();
    chat.setDraft('already typed', 13);
    await chat.editQueued({ kind: 'steer', index: 0, text: 'a' });
    expect(api.removeQueued).toHaveBeenCalledWith('t1', { kind: 'steer', index: 0, text: 'a' });
    expect(chat.draft()).toBe('already typed\n\na');
  });

  it('a queue action that fails says so and reads pi’s queue again', async () => {
    const chat = await make();
    api.queueSnapshot.mockClear();
    api.removeQueued.mockRejectedValueOnce(new Error('The queue changed in the meantime.'));
    expect(await chat.removeQueued({ kind: 'steer', index: 0, text: 'a' })).toBe(false);
    expect(chat.notices().at(-1)?.text).toContain('The queue changed');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.queueSnapshot).toHaveBeenCalledWith('t1');
  });

  describe('skill and prompt-template chips', () => {
    const alpha = { kind: 'skill' as const, name: 'alpha', scope: 'project' };

    /** The chat store with the skills in its command list, streaming so that a send is queued and `api.queue` sees it. */
    const makeWithSkills = async (streaming = false) => {
      api.commands.mockResolvedValue(withSkills());
      TestBed.overrideProvider(ChatConnectors, { useValue: { menuGroups: () => [] } });
      TestBed.overrideProvider(ChatTree, {
        useValue: {
          branch: () => undefined,
          recallLast: async () => false,
          commitBranch: async () => undefined,
          refresh: async () => undefined,
        },
      });
      if (streaming) api.stats.mockResolvedValue(stats({ streaming: true } as never));
      const chat = await make();
      return chat;
    };
    afterEach(() => {
      api.commands.mockImplementation(async (id: string) => (void id, commands()));
      api.stats.mockImplementation(async (id: string) => (void id, stats()));
    });

    it('starts a normal run after idle hydration even if cached statistics still say streaming', async () => {
      const subscribe = vi.spyOn(HttpAgent.prototype, 'subscribe');
      try {
        const chat = await makeWithSkills(true);
        const subscriber = subscribe.mock.calls
          .map(([value]) => value)
          .find(
            (value): value is AgentSubscriber =>
              !!value && typeof value === 'object' && 'onToolCallStartEvent' in value && 'onRunFinishedEvent' in value,
          );
        subscriber?.onCustomEvent?.({
          event: {
            name: THREAD_HYDRATION_EVENT,
            value: {
              messages: [],
              state: {},
              composers: [],
              running: false,
              view: { promptActive: false },
            },
          },
        } as never);
        expect(chat.stats()?.streaming).toBe(true);
        expect(chat.promptActive()).toBe(false);
        api.queue.mockClear();
        const run = vi
          .spyOn(TestBed.inject(CopilotKit).core, 'runAgent')
          .mockResolvedValue({ result: undefined, newMessages: [] });
        try {
          chat.setDraft('Continue the new branch');
          await chat.submit();
          expect(run).toHaveBeenCalledOnce();
          expect(api.queue).not.toHaveBeenCalled();
        } finally {
          run.mockRestore();
        }
      } finally {
        subscribe.mockRestore();
      }
    });

    it.each([false, true])(
      'keeps rapid steering requests ordered when the first request fails (%s)',
      async (failFirst) => {
        const chat = await makeWithSkills(true);
        let finish!: () => void;
        api.queue.mockImplementationOnce(
          () =>
            new Promise<undefined>((resolve, reject) => {
              finish = () => (failFirst ? reject(new Error('first request failed')) : resolve(undefined));
            }),
        );
        chat.setDraft('alpha steer');
        const first = chat.submit();
        await vi.advanceTimersByTimeAsync(0);
        chat.setDraft('bravo steer');
        const second = chat.submit();
        await vi.advanceTimersByTimeAsync(0);
        expect(api.queue).toHaveBeenCalledTimes(1);
        finish();
        await Promise.all([first, second]);
        expect(
          api.queue.mock.calls.map((args) => (args as unknown as [string, { content: string }])[1].content),
        ).toEqual(['alpha steer', 'bravo steer']);
      },
    );

    it('preserves the next draft when an asynchronous input transform finishes', async () => {
      const chat = await makeWithSkills(true);
      let finish!: () => void;
      TestBed.inject(ComposerExtensions).addTransform({
        id: 'delayed',
        order: 100,
        transform: (input) =>
          new Promise((resolve) => {
            finish = () => resolve(input);
          }),
      });
      chat.setDraft('alpha steer');
      const sending = chat.submit();
      await vi.advanceTimersByTimeAsync(0);
      chat.setDraft('bravo steer');
      finish();
      await sending;
      expect(chat.draft()).toBe('bravo steer');
      expect((api.queue.mock.calls[0] as unknown as [string, { content: string }])[1].content).toBe('alpha steer');
    });

    it('adds a chip once, in order, and takes it away again', async () => {
      const chat = await makeWithSkills();
      expect(chat.addChip(alpha)).toBe(true);
      expect(chat.addChip(alpha)).toBe(false);
      expect(chat.addCommandChip('skill:beta')).toBe(true);
      expect(chat.addCommandChip('review')).toBe(true);
      expect(chat.addCommandChip('compact')).toBe(false);
      expect(chat.chips().map((c) => `${c.kind}:${c.name}`)).toEqual(['skill:alpha', 'skill:beta', 'prompt:review']);
      chat.removeChip({ kind: 'skill', name: 'beta' });
      expect(chat.chips().map((c) => c.name)).toEqual(['alpha', 'review']);
    });

    it('a chip alone makes a message; a pinned one alone does not', async () => {
      const chat = await makeWithSkills();
      expect(chat.canSend()).toBe(false);
      chat.addChip(alpha);
      expect(chat.canSend()).toBe(true);
      chat.togglePin(alpha);
      expect(chat.canSend()).toBe(false);
      chat.setDraft('go', 2);
      expect(chat.canSend()).toBe(true);
    });

    it('Backspace in an empty composer takes the last chip back; with text in it, Backspace is left alone', async () => {
      const chat = await makeWithSkills();
      chat.addChip(alpha);
      chat.addCommandChip('skill:beta');
      const backspace = () => {
        const event = new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true });
        chat.handleKey(event);
        return event.defaultPrevented;
      };
      chat.setDraft('x', 1);
      expect(backspace()).toBe(false);
      expect(chat.chips()).toHaveLength(2);
      chat.setDraft('', 0);
      expect(backspace()).toBe(true);
      expect(chat.chips().map((c) => c.name)).toEqual(['alpha']);
      backspace();
      expect(chat.chips()).toEqual([]);
      expect(backspace()).toBe(false);
    });

    it('sends the chips beside the text; what was sent leaves the composer and the pinned chip stays for the next message', async () => {
      const chat = await makeWithSkills(true);
      chat.addChip(alpha);
      chat.addCommandChip('skill:beta');
      chat.togglePin(alpha);
      chat.setDraft('check the parser', 16);
      await chat.submit();
      expect(api.queue).toHaveBeenCalledTimes(1);
      const [threadId, message, behavior, fileRefs, skills] = api.queue.mock.calls[0] as unknown as [
        string,
        { content: string },
        string,
        string[],
        unknown[],
      ];
      expect([threadId, message.content, behavior, fileRefs]).toEqual(['t1', 'check the parser', 'steer', []]);
      expect(skills).toEqual([
        { kind: 'skill', name: 'alpha', pinned: true, scope: 'project' },
        { kind: 'skill', name: 'beta', pinned: false, scope: 'user' },
      ]);
      expect(chat.chips().map((c) => [c.name, c.pinned])).toEqual([['alpha', true]]);
      expect(chat.draft()).toBe('');

      // The next message carries the pinned chip again, and the person can let it go.
      chat.setDraft('and again', 9);
      await chat.submit();
      expect((api.queue.mock.calls[1] as unknown[])[4]).toEqual([
        { kind: 'skill', name: 'alpha', pinned: true, scope: 'project' },
      ]);
      chat.togglePin(alpha);
      chat.setDraft('last one', 8);
      await chat.submit();
      expect((api.queue.mock.calls[2] as unknown[])[4]).toEqual([
        { kind: 'skill', name: 'alpha', pinned: false, scope: 'project' },
      ]);
      expect(chat.chips()).toEqual([]);
    });

    it('a run carries the chips in forwardedProps.skills', async () => {
      const chat = await makeWithSkills();
      const run = vi.fn(async () => undefined);
      (chat as unknown as { _copilotKit: { core: { runAgent: unknown } } })._copilotKit.core.runAgent = run;
      chat.addChip(alpha);
      chat.addCommandChip('review');
      await chat.submit();
      expect(run).toHaveBeenCalledTimes(1);
      const call = (run.mock.calls[0] as unknown as [{ forwardedProps: { skills?: unknown[] } }])[0];
      expect(call.forwardedProps.skills).toEqual([
        { kind: 'skill', name: 'alpha', pinned: false, scope: 'project' },
        { kind: 'prompt', name: 'review', pinned: false, scope: 'user' },
      ]);
    });

    it('chips belong to a thread: another thread has its own, and the first is still there', async () => {
      const chat = await makeWithSkills();
      chat.addChip(alpha);
      threads.open(thread('t2'));
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      expect(chat.chips()).toEqual([]);
      chat.addCommandChip('skill:beta');
      threads.open(thread('t1'));
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      expect(chat.chips().map((c) => c.name)).toEqual(['alpha']);
    });

    it('remembers the pinned chips of a thread between launches, and only those', async () => {
      const chat = await makeWithSkills();
      chat.addChip(alpha);
      chat.addCommandChip('skill:beta');
      chat.togglePin(alpha);
      const saved = JSON.parse(localStorage.getItem('pi-kit.pinned-chips') ?? '{}') as Record<
        string,
        { name: string }[]
      >;
      expect(saved['t1'].map((c) => c.name)).toEqual(['alpha']);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideCopilotKit({ selfManagedAgents: { pi: new HttpAgent({ url: 'http://127.0.0.1:1/agent/pi/run' }) } }),
          { provide: ThreadsStore, useValue: threads },
          { provide: HealthStore, useValue: { state: () => 'ok', epoch: () => 0 } },
          ...provideMockApi(
            [
              [sessionStats, api.stats, (o) => [o.path?.['id'], o.signal]],
              [sessionModels, api.models, (o) => [o.query?.['thread'], o.signal]],
              [sessionListCommands, api.commands, (o) => [o.path?.['id'], o.signal]],
              [threadsListFeedback, api.feedback, (o) => [o.path?.['id'], o.signal]],
              [threadsPutFeedback, api.rate, (o) => [o.path?.['id'], o.body?.['messageId'], o.body?.['rating']]],
              [sessionSetModel, api.setModel, (o) => [o.path?.['id'], o.body]],
              [settingsPatch, api.setPinnedModels, (o) => [o.body?.['enabledModels']]],
              [composerComposer, api.composer, (o) => [o.path?.['id'], o.signal]],
              [composerComplete, api.complete, (o) => [o.path?.['id'], o.body?.['text'], o.body?.['cursor'], o.signal]],
              [queueQueue, api.queueSnapshot, (o) => [o.path?.['id']]],
              [queuePromote, api.promoteQueued, (o) => [o.path?.['id'], o.body]],
              [queueRemove, api.removeQueued, (o) => [o.path?.['id'], o.body]],
              [queueMerge, api.mergeQueued, (o) => [o.path?.['id']]],
              [queueClear, api.clearQueued, (o) => [o.path?.['id']]],
            ],
            [],
            [
              [
                /^\/api\/copilotkit\/agent\/pi\/run$/,
                api.queue,
                (_path, body) => {
                  const forwarded = body['forwardedProps'] as Record<string, unknown>;
                  return [
                    body['threadId'],
                    (body['messages'] as unknown[])[0],
                    forwarded['streamingBehavior'],
                    forwarded['fileRefs'] ?? [],
                    forwarded['skills'] ?? [],
                  ];
                },
              ],
            ],
          ),
        ],
      });
      const again = await make();
      expect(again.chips().map((c) => [c.name, c.pinned])).toEqual([['alpha', true]]);
    });

    it('picking a skill from the / menu puts a chip in the row and takes the typed token out of the text', async () => {
      const chat = await makeWithSkills();
      chat.setDraft('/skill:al', 9);
      await vi.advanceTimersByTimeAsync(10);
      expect(chat.menuGroups().map((g) => g.title)).toEqual(['Skills']);
      chat.pickMenuItem('skill:alpha');
      expect(chat.chips().map((c) => c.name)).toEqual(['alpha']);
      expect(chat.draft()).toBe('');
      // The same skill again is shown as already there and cannot be picked.
      chat.setDraft('/skill:al', 9);
      await vi.advanceTimersByTimeAsync(10);
      expect(chat.menuGroups()[0].items[0].disabled).toBe(true);
      expect(chat.menuFlat()).toEqual([]);
    });

    it('a / after other words offers the skills and templates only, and the chip leaves the sentence whole', async () => {
      const chat = await makeWithSkills();
      chat.setDraft('use /re for the diff', 7);
      await vi.advanceTimersByTimeAsync(10);
      expect(chat.menuOpen()).toBe(true);
      expect(chat.menuGroups().map((g) => g.title)).toEqual(['Prompt templates']);
      chat.pickMenuItem('review');
      expect(chat.chips().map((c) => `${c.kind}:${c.name}`)).toEqual(['prompt:review']);
      expect(chat.draft()).toBe('use for the diff');
      expect(chat.caret()).toBe(4);
      // Built-ins are not offered after other words, and a path is not a command.
      chat.setDraft('then /comp', 10);
      await vi.advanceTimersByTimeAsync(10);
      expect(chat.menuOpen()).toBe(false);
      chat.setDraft('open /etc/hosts', 15);
      await vi.advanceTimersByTimeAsync(10);
      expect(chat.menuOpen()).toBe(false);
    });

    it('the ⊕ menu adds a chip for a skill and still types a built-in', async () => {
      const chat = await makeWithSkills();
      const skills = chat
        .toolsMenu()
        .find((item) => typeof item === 'object' && item.label === 'Skills') as unknown as {
        items: { label: string; action: () => void }[];
      };
      skills.items.find((i) => i.label === '/skill:beta')?.action();
      expect(chat.chips().map((c) => c.name)).toEqual(['beta']);
      expect(chat.draft()).toBe('');
    });
  });

  it('regression: a thread switch reads the model list once, and again only when the model really changes', async () => {
    const chat = await make();
    const settle = async (): Promise<void> => {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    };
    api.models.mockClear();
    threads.open(thread('t2'));
    await settle();
    expect(chat.model()).toEqual({ provider: 'anthropic', id: 'opus' });
    expect(api.models).toHaveBeenCalledExactlyOnceWith('t2', expect.any(AbortSignal));
    await chat.refreshStats();
    await settle();
    expect(api.models).toHaveBeenCalledTimes(1);
    api.stats.mockImplementationOnce(async () =>
      stats({ model: { provider: 'anthropic', id: 'sonnet', name: 'Sonnet' } }),
    );
    await chat.refreshStats();
    await settle();
    expect(chat.model()).toMatchObject({ provider: 'anthropic', id: 'sonnet' });
    expect(api.models).toHaveBeenCalledTimes(2);
  });

  it('regression: a reconnect of the same thread that lands on another model reads the model list again', async () => {
    const chat = await make();
    const settle = async (): Promise<void> => {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    };
    await settle();
    api.models.mockClear();
    api.stats.mockImplementation(async () => stats({ model: { provider: 'anthropic', id: 'sonnet', name: 'Sonnet' } }));
    try {
      chat.reconnect();
      await settle();
      expect(chat.model()).toMatchObject({ id: 'sonnet' });
      expect(api.models).toHaveBeenCalledTimes(2);
    } finally {
      api.stats.mockImplementation(async (id: string) => (void id, stats()));
    }
  });

  it('regression: a reconnect that restores the same model from the replay cache reads the model list again', async () => {
    const chat = await make();
    const settle = async (): Promise<void> => {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    };
    await settle();
    expect(chat.modelList()).toBeDefined();
    TestBed.inject(ThreadReplayCacheStore).record('t1', {
      cursor: 'g:1',
      messages: [],
      state: {},
      interrupts: [],
      view: { stats: chat.stats() } as never,
    });
    api.models.mockClear();
    chat.reconnect();
    await settle();
    expect(api.models).toHaveBeenCalledTimes(1);
    expect(chat.modelList()).toBeDefined();
  });

  it('starts over when another thread opens', async () => {
    const chat = await make();
    chat.setRunError({ message: 'boom' });
    threads.open(thread('t2'));
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.threadId()).toBe('t2');
    expect(chat.runError()).toBeUndefined();
    expect(api.stats).toHaveBeenLastCalledWith('t2', expect.any(AbortSignal));
  });
  it('does not apply a model mutation after another thread becomes current', async () => {
    const chat = await make();
    let finish!: (value: SessionStats) => void;
    api.setModel.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const saving = chat.setEffort('high');
    await vi.advanceTimersByTimeAsync(0);
    threads.open(thread('t2'));
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    chat.setStats(stats({ model: { provider: 'other', id: 'thread-b', name: 'B' } }));
    finish(stats({ model: { provider: 'anthropic', id: 'thread-a', name: 'A' }, thinkingLevel: 'high' }));
    expect(await saving).toBe(false);
    expect(chat.model()?.id).toBe('thread-b');
    expect(chat.modelError()).toBeUndefined();
  });

  it('ignores a model-list error from the previous thread', async () => {
    const chat = await make();
    let fail!: (error: Error) => void;
    api.models.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const loading = chat.loadModels();
    threads.open(thread('t2'));
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    fail(new Error('thread-a failed'));
    await loading;
    expect(chat.modelError()).toBeUndefined();
  });

  it('rolls back only the failed rating, preserving another successful rating', async () => {
    const chat = await make();
    let fail!: (error: Error) => void;
    api.rate.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const first = chat.rate('a', 'up');
    await chat.rate('b', 'down');
    fail(new Error('offline'));
    await first;
    expect(chat.feedback()).toEqual({ b: 'down' });
  });

  it('does not roll back ratings into a different thread', async () => {
    const chat = await make();
    await chat.rate('old', 'up');
    let fail!: (error: Error) => void;
    api.rate.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const saving = chat.rate('a', 'up');
    threads.open(thread('t2'));
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    await chat.rate('b', 'down');
    fail(new Error('offline'));
    await saving;
    expect(chat.feedback()).toEqual({ b: 'down' });
  });

  it('keeps menu selection valid as completion results change', async () => {
    TestBed.configureTestingModule({ providers: [{ provide: ChatConnectors, useValue: { menuGroups: () => [] } }] });
    const chat = await make();
    chat.setDraft('/', 1);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(10);
    chat.selectMenuItem('compact');
    expect(chat.menuSelected()).toBe('compact');
    chat.setDraft('/new', 4);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(10);
    expect(chat.menuSelected()).toBe('new');
  });

  it('orders ratings of the same message and restores the confirmed rating when both saves fail', async () => {
    const chat = await make();
    let fail!: (error: Error) => void;
    api.rate.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    api.rate.mockRejectedValueOnce(new Error('second failed'));
    const first = chat.rate('a', 'up');
    const second = chat.rate('a', 'down');
    expect(chat.feedback()['a']).toBe('down');
    expect(api.rate).toHaveBeenCalledTimes(1);
    fail(new Error('first failed'));
    await Promise.all([first, second]);
    expect(chat.feedback()).toEqual({});
  });

  it('regression: reconnect restarts cancelled command hydration', async () => {
    let finish!: (value: Command[]) => void;
    api.commands.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const chat = await make();
    chat.reconnect();
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    finish(commands());
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.commands().map((c) => c.name)).toEqual(['new', 'compact']);
  });

  it('regression: latest effort selection wins while an earlier save is pending', async () => {
    const chat = await make();
    let finish!: (value: SessionStats) => void;
    api.setModel.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = chat.setEffort('high');
    await vi.advanceTimersByTimeAsync(0);
    api.setModel.mockResolvedValueOnce(stats({ thinkingLevel: 'off' }));
    const second = chat.setEffort('off');
    finish(stats({ thinkingLevel: 'high' }));
    await Promise.all([first, second]);
    expect(chat.effort()).toBe('off');
  });

  it.each([false, true])(
    'regression: a delayed branch submission is invalid after navigation (return to original: %s)',
    async (returnToOriginal) => {
      let finish!: () => void;
      let started = false;
      const commitBranch = vi.fn(() => {
        started = true;
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      });
      TestBed.configureTestingModule({
        providers: [{ provide: ChatTree, useValue: { branch: () => ({}), commitBranch } }],
      });
      const chat = await make();
      const run = vi
        .spyOn(TestBed.inject(CopilotKit).core, 'runAgent')
        .mockResolvedValue({ newMessages: [], result: undefined });
      chat.setDraft('prompt for thread A');
      const sending = chat.submit();
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toBe(true);
      threads.open(thread('t2'));
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      if (returnToOriginal) {
        threads.open(thread('t1'));
        TestBed.tick();
        await vi.advanceTimersByTimeAsync(0);
      }
      chat.setDraft('a newer draft');
      finish();
      await sending;
      expect(run).not.toHaveBeenCalled();
      expect(chat.draft()).toBe('a newer draft');
    },
  );

  it('submits a branch after replaying the same thread', async () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ChatTree,
          useValue: {
            branch: () => ({}),
            commitBranch: async () => {
              TestBed.inject(ChatStore).reconnect();
              TestBed.tick();
              await vi.advanceTimersByTimeAsync(0);
            },
          },
        },
      ],
    });
    const chat = await make();
    const run = vi.spyOn(TestBed.inject(CopilotKit).core, 'runAgent').mockImplementation(async ({ agent }) => {
      for (const s of [...agent.subscribers]) await s.onEvent?.({ event: { type: EventType.RUN_FINISHED } } as never);
      return { newMessages: [], result: undefined };
    });
    chat.setDraft('a valid branch prompt');
    await chat.submit();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        agent: expect.objectContaining({
          threadId: 't1',
          messages: expect.arrayContaining([expect.objectContaining({ content: 'a valid branch prompt' })]),
        }),
      }),
    );
    expect(chat.draft()).toBe('');
  });

  describe('branches that travel with the prompt', () => {
    const intent = { turnId: 'u1', cut: 'before' as const, expectedRevision: 'r1' };
    const pending = { entryId: 'u1' };
    const port = {
      branch: vi.fn((): typeof pending | undefined => pending),
      commitBranch: vi.fn(async () => intent),
      branchBefore: vi.fn(async (): Promise<typeof intent | undefined> => intent),
      cancelBranch: vi.fn(),
      recallLast: vi.fn(async (): Promise<boolean | undefined> => false),
      refresh: vi.fn(async () => undefined),
    };
    const acp = (id: string) => thread(id, { harness: { kind: 'acp', agentId: 'freehand' } });
    const effort: HarnessOption = {
      id: 'effort.native',
      name: 'Effort',
      category: 'thought_level',
      current: 'low',
      choices: [
        { id: 'low', name: 'Low' },
        { id: 'high-v2', name: 'High' },
      ],
    };
    const settle = async () => {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    };
    /** The store with one message, and a run that the backend takes (a transcript of the new path names the message) or refuses. */
    const makeBranching = async (taken = true) => {
      TestBed.overrideProvider(ChatTree, { useValue: port });
      const chat = await make();
      const run = vi.spyOn(TestBed.inject(CopilotKit).core, 'runAgent').mockImplementation(async ({ agent }) => {
        // A refused run ends with a transcript as well, directly before its error.
        const events = [
          { type: EventType.RUN_STARTED },
          { type: EventType.MESSAGES_SNAPSHOT, metadata: taken ? named(agent.messages.at(-1)?.id) : {} },
          { type: taken ? EventType.RUN_FINISHED : EventType.RUN_ERROR },
        ];
        for (const event of events) for (const s of [...agent.subscribers]) await s.onEvent?.({ event } as never);
        return { newMessages: [], result: undefined };
      });
      chat.requestDone();
      chat.agent().setMessages([{ id: 'u1', role: 'user', content: 'again' }]);
      await settle();
      return { chat, run };
    };
    beforeEach(() => {
      for (const fn of Object.values(port)) fn.mockClear();
    });

    it.each(['prompt', 'edit'])(
      'does not send an effort draft as an unverified setting during discovery (%s)',
      async (flow) => {
        if (flow === 'prompt') port.branch.mockReturnValue(undefined);
        try {
          threads.open({ ...acp('t1'), harnessOptions: [effort] });
          const { chat, run } = await makeBranching();
          chat.selectHarnessOption('effort.native', 'high-v2');
          chat.setDraft('send my draft');
          threads.open(acp('t2'));
          await settle();
          let finish!: (options: HarnessOption[]) => void;
          api.agentOptions.mockImplementationOnce(() => new Promise<HarnessOption[]>((resolve) => (finish = resolve)));
          threads.open(acp('t1'));
          await settle();
          expect(chat.preparingAgent()).toBe(true);
          expect(chat.agentOptions()).toEqual([]);
          await chat.submit();
          expect(run).not.toHaveBeenCalled();
          expect(chat.canSend()).toBe(false);
          expect(chat.draft()).toBe('send my draft');
          finish([effort]);
          await settle();
        } finally {
          port.branch.mockReturnValue(pending);
        }
      },
    );

    const chosen = {
      harnessOptions: { 'effort.native': 'high-v2' },
      harnessOptionCategories: { 'effort.native': 'thought_level' },
    };
    it.each([
      ['still offers the setting', chosen],
      ['no longer offers the setting', { harnessOptions: {} }],
      // The host checks the category when it applies the value, so a failure must not block the thread.
      ['fails', chosen],
    ])('waits for discovery that restarts during a submission and then %s', async (result, settings) => {
      threads.open({ ...acp('t1'), harnessOptions: [effort] });
      const { chat, run } = await makeBranching();
      chat.selectHarnessOption('effort.native', 'high-v2');
      chat.setDraft('edited');
      let finish!: () => void;
      api.agentOptions.mockImplementationOnce(
        () =>
          new Promise<HarnessOption[]>((resolve, reject) => {
            finish = () =>
              result === 'fails' ? reject(new Error('offline')) : resolve(settings === chosen ? [effort] : []);
          }),
      );
      port.commitBranch.mockImplementationOnce(async () => {
        threads.open(acp('t1'));
        return intent;
      });
      const sending = chat.submit();
      await settle();
      await settle();
      expect(chat.canSend()).toBe(false);
      expect(run).not.toHaveBeenCalled();
      expect(chat.draft()).toBe('edited');
      finish();
      await settle();
      await settle();
      await sending;
      expect(run).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ forwardedProps: { ...settings, piKitBranch: intent } }),
      );
      expect(chat.draft()).toBe('');
    });

    const mode: HarnessOption = {
      id: 'mode',
      name: 'Permissions',
      category: 'mode',
      current: 'auto',
      choices: [
        { id: 'review', name: 'Review each change' },
        { id: 'auto', name: 'Automatic' },
      ],
    };

    it.each([
      { change: 'missing', offered: [] as HarnessOption[] },
      { change: 'repurposed', offered: [{ ...mode, category: 'thought_level' as const }] },
      { change: 'without the value', offered: [{ ...mode, choices: mode.choices.slice(1) }] },
    ])(
      'does not silently drop an explicit permission mode when discovery restarts during send ($change)',
      async ({ offered }) => {
        threads.open({ ...acp('t1'), harnessOptions: [mode] });
        const { chat, run } = await makeBranching();
        chat.selectHarnessOption('mode', 'review');
        chat.setDraft('edited');
        expect(chat.agentOptions()[0].current).toBe('review');
        let finish!: (options: HarnessOption[]) => void;
        api.agentOptions.mockImplementationOnce(() => new Promise<HarnessOption[]>((resolve) => (finish = resolve)));
        port.commitBranch.mockImplementationOnce(async () => {
          threads.open(acp('t1'));
          return intent;
        });
        const sending = chat.submit();
        await settle();
        await settle();
        expect(run).not.toHaveBeenCalled();
        // Reopening the fake thread resets the agent. Replay its history before discovery completes.
        chat.agent().setMessages([{ id: 'u1', role: 'user', content: 'again' }]);
        finish(offered);
        await settle();
        await settle();
        await sending;
        expect(run).not.toHaveBeenCalled();
        expect(chat.draft()).toBe('edited');
        expect(port.cancelBranch).not.toHaveBeenCalled();
        expect(chat.runError()).toBeDefined();
        expect(chat.agent().messages.map((m) => m.id)).toEqual(['u1']);

        // The user was told, and the composer shows the setting that applies now.
        expect(chat.canSend()).toBe(true);
        await chat.submit();
        expect(run).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ forwardedProps: { harnessOptions: {}, piKitBranch: intent } }),
        );
        expect(chat.runError()).toBeUndefined();
      },
    );

    it.each([
      { missing: 'option', rest: [] as HarnessOption[] },
      { missing: 'value', rest: [{ ...effort, choices: effort.choices.slice(0, 1) }] },
    ])('keeps an effort whose $missing can return with the pending model', async ({ rest }) => {
      const model: HarnessOption = {
        id: 'model',
        name: 'Model',
        category: 'model',
        current: 'small',
        choices: [
          { id: 'small', name: 'Small' },
          { id: 'large', name: 'Large' },
        ],
      };
      threads.open({ ...acp('t1'), harnessOptions: [model, effort] });
      const { chat, run } = await makeBranching();
      chat.selectHarnessOption('model', 'large');
      chat.selectHarnessOption('effort.native', 'high-v2');
      threads.open({ ...acp('t1'), harnessOptions: [model, ...rest] });
      await settle();
      expect(chat.agentOptions().map((o) => o.current)).toEqual(['large', ...rest.map(() => 'high-v2')]);
      chat.setDraft('edited');
      await chat.submit();
      expect(run).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          forwardedProps: {
            harnessOptions: { model: 'large', 'effort.native': 'high-v2' },
            harnessOptionCategories: { model: 'model', 'effort.native': 'thought_level' },
            piKitBranch: intent,
          },
        }),
      );
      expect(chat.harnessChanges()).toEqual({});
    });

    it('does not forward a stale setting that the composer now shows as another value', async () => {
      threads.open({ ...acp('t1'), harnessOptions: [effort] });
      const { chat } = await makeBranching();
      chat.selectHarnessOption('effort.native', 'high-v2');
      threads.open({
        ...acp('t1'),
        harnessOptions: [
          {
            ...effort,
            choices: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
            ],
          },
        ],
      });
      await settle();
      expect(chat.agentOptions()[0].current).toBe('low');
      expect(chat.harnessChanges()).not.toHaveProperty(['effort.native']);
    });

    it('keeps the first prompt if placement removes a selected permission mode', async () => {
      threads.open({ ...acp('t1'), harnessOptions: [mode] });
      const chat = await make();
      const run = vi
        .spyOn(TestBed.inject(CopilotKit).core, 'runAgent')
        .mockResolvedValue({ newMessages: [], result: undefined });
      chat.selectHarnessOption('mode', 'review');
      chat.setDraft('first prompt');
      expect(chat.agentOptions()[0].current).toBe('review');
      expect(chat.canSend()).toBe(true);
      api.agentOptions.mockResolvedValueOnce([]);
      TestBed.inject(ComposerExtensions).addTransform({
        id: 'where',
        order: 25,
        transform: async (input) => {
          threads.open(acp('t1'));
          await settle();
          return input;
        },
      });
      const pendingSend = chat.submit();
      await settle();
      await settle();
      await pendingSend;
      expect(run).not.toHaveBeenCalled();
      expect(chat.draft()).toBe('first prompt');
      expect(chat.messages()).toEqual([]);
      expect(chat.runError()).toBeDefined();
      expect(chat.canSend()).toBe(true);
    });

    it('does not apply the permission mode of the next draft to an edit waiting for its target', async () => {
      threads.open({ ...acp('t1'), harnessOptions: [mode] });
      const { chat, run } = await makeBranching();
      chat.selectHarnessOption('mode', 'review');
      chat.setDraft('pending edit');
      let finish!: () => void;
      port.commitBranch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(intent);
          }),
      );
      const sending = chat.submit();
      await settle();
      chat.setDraft('only for next prompt');
      chat.selectHarnessOption('mode', 'auto');
      finish();
      await sending;
      expect(chat.draft()).toBe('only for next prompt');
      expect(run).toHaveBeenCalledOnce();
      expect(run.mock.calls[0][0]).toMatchObject({ forwardedProps: { harnessOptions: { mode: 'review' } } });
      expect(chat.harnessChanges()).toEqual({ mode: 'auto' });
    });

    it.each(['edit', 'prompt'])('holding Enter cannot bypass a permission warning (%s)', async (flow) => {
      threads.open({ ...acp('t1'), harnessOptions: [mode] });
      const { chat, run } = await makeBranching();
      if (flow === 'prompt') port.branch.mockReturnValue(undefined);
      try {
        chat.selectHarnessOption('mode', 'review');
        chat.setDraft('only with approval');
        threads.open({ ...acp('t1'), harnessOptions: [{ ...mode, choices: mode.choices.slice(1) }] });
        await settle();
        const enter = (repeat: boolean) =>
          chat.handleKey(new KeyboardEvent('keydown', { key: 'Enter', repeat, cancelable: true }));
        enter(false);
        await settle();
        expect(chat.runError()).toBeDefined();
        expect(chat.draft()).toBe('only with approval');
        expect(run).not.toHaveBeenCalled();
        enter(true);
        await settle();
        expect(run.mock.calls.map(([args]) => args.forwardedProps)).toEqual([]);
        expect(chat.draft()).toBe('only with approval');
      } finally {
        port.branch.mockReturnValue(pending);
      }
    });

    it.each(['refused', 'stopped'])('keeps an ACP prompt %s before dispatch', async (outcome) => {
      const model: HarnessOption = {
        id: 'model',
        name: 'Model',
        category: 'model',
        current: 'provider/first',
        choices: [
          { id: 'provider/first', name: 'First' },
          { id: 'provider/second', name: 'Second' },
        ],
      };
      const permission: HarnessOption = {
        ...mode,
        current: 'native-default',
        choices: [
          { id: 'native-default', name: 'Default' },
          { id: 'native-review', name: 'Review' },
        ],
      };
      threads.open({ ...acp('t1'), harnessOptions: [model, permission] });
      const chat = await make();
      const { of } = await import('rxjs');
      const run = vi
        .spyOn(chat.agent(), 'run')
        .mockImplementation(({ threadId, runId }) =>
          of(
            { type: EventType.RUN_STARTED, threadId, runId },
            { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
            outcome === 'stopped'
              ? { type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } }
              : { type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' },
          ),
        );
      chat.selectHarnessOption('model', 'provider/second');
      chat.selectHarnessOption('mode', 'native-review');
      chat.setDraft('only with approval');
      await chat.submit();
      expect(run).toHaveBeenCalledOnce();
      if (outcome === 'refused') expect(chat.runError()).toMatchObject({ message: 'Unsupported agent setting.' });
      expect(chat.agent().messages).toEqual([]);
      expect(chat.draft()).toBe('only with approval');
      expect(chat.harnessChanges()).toEqual({ model: 'provider/second', mode: 'native-review' });
    });

    it.each(['HTTP refusal', 'RUN_ERROR before start', 'empty response'])(
      'keeps an unsent ACP draft and its mode on %s',
      async (failure) => {
        threads.open({ ...acp('t1'), harnessOptions: [mode] });
        const chat = await make();
        const run = vi.spyOn(chat.agent(), 'run');
        const conflict = {
          type: EventType.RUN_ERROR,
          message: 'Thread already running',
          code: 'THREAD_ALREADY_RUNNING',
        };
        const response =
          failure === 'HTTP refusal'
            ? new Response('busy', { status: 409 })
            : new Response(failure === 'empty response' ? '' : `data: ${JSON.stringify(conflict)}\n\n`, {
                headers: { 'Content-Type': 'text/event-stream' },
              });
        const http = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
        try {
          chat.selectHarnessOption('mode', 'review');
          chat.setDraft('only with approval');
          await chat.submit();
          await settle();
          expect(run).toHaveBeenCalledOnce();
          expect(run.mock.calls[0][0].forwardedProps).toMatchObject({ harnessOptions: { mode: 'review' } });
          const reason =
            failure === 'HTTP refusal'
              ? 'busy'
              : failure === 'empty response'
                ? 'before trying again'
                : conflict.message;
          expect(chat.runError()?.message).toContain(reason);
          expect(chat.draft()).toBe('only with approval');
          expect(chat.harnessChanges()).toEqual({ mode: 'review' });
          expect(chat.agent().messages).toEqual([]);
        } finally {
          http.mockRestore();
        }
      },
    );

    it('leaves the next draft and choice alone when the host refuses the prompt before dispatch', async () => {
      threads.open({ ...acp('t1'), harnessOptions: [mode] });
      const chat = await make();
      const { of } = await import('rxjs');
      vi.spyOn(chat.agent(), 'run').mockImplementation(({ threadId, runId }) => {
        // The host is still checking the prompt when the user starts the next one.
        chat.setDraft('next prompt');
        chat.selectHarnessOption('mode', 'auto');
        return of(
          { type: EventType.RUN_STARTED, threadId, runId },
          { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
          { type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' },
        );
      });
      chat.selectHarnessOption('mode', 'review');
      chat.setDraft('only with approval');
      await chat.submit();
      expect(chat.runError()).toMatchObject({ message: 'Unsupported agent setting.' });
      expect(chat.draft()).toBe('next prompt');
      expect(chat.harnessChanges()).toEqual({ mode: 'auto' });
    });

    it.each([
      { host: 'named the prompt on its start', receipts: true },
      // A host from before receipts takes the prompt with the start that shows it.
      { host: 'showed the prompt in its start', receipts: false },
    ])('does not bring back a prompt whose run fails after the host $host', async ({ receipts }) => {
      threads.open({ ...acp('t1'), harnessOptions: [mode] });
      const chat = await make();
      const { of } = await import('rxjs');
      vi.spyOn(chat.agent(), 'run').mockImplementation((input) =>
        of(
          {
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
            input: { ...input, messages: input.messages.slice(-1) },
            ...(receipts && { metadata: named(input.messages.at(-1)?.id) }),
          },
          { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
          { type: EventType.RUN_ERROR, message: 'The model failed.' },
        ),
      );
      chat.selectHarnessOption('mode', 'review');
      chat.setDraft('already with the agent');
      await chat.submit();
      expect(chat.runError()).toMatchObject({ message: 'The model failed.' });
      expect(chat.draft()).toBe('');
      expect(chat.harnessChanges()).toEqual({});
    });

    it.each([
      { engine: 'pi', open: () => threads.open(thread('t1')) },
      { engine: 'an agent', open: () => threads.open(acp('t1')) },
    ])('brings back a prompt that $engine only showed in its start and then refused', async ({ open }) => {
      open();
      const chat = await make();
      const { of } = await import('rxjs');
      vi.spyOn(chat.agent(), 'run').mockImplementation((input) =>
        of(
          { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId, input, metadata: named(false) },
          { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
          { type: EventType.RUN_ERROR, message: 'No API key.' },
        ),
      );
      chat.setDraft('never taken');
      await chat.submit();
      expect(chat.runError()).toMatchObject({ message: 'No API key.' });
      expect(chat.draft()).toBe('never taken');
      expect(chat.agent().messages).toEqual([]);
    });

    it('keeps a prompt that pi named before its run failed', async () => {
      threads.open(thread('t1'));
      const chat = await make();
      const { of } = await import('rxjs');
      vi.spyOn(chat.agent(), 'run').mockImplementation((input) => {
        const id = input.messages.at(-1)?.id;
        return of(
          { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId, input, metadata: named(false) },
          { type: EventType.CUSTOM, name: 'pi.accepted', value: {}, metadata: named(id) },
          { type: EventType.RUN_ERROR, message: 'The model failed.' },
        );
      });
      chat.setDraft('with pi');
      await chat.submit();
      expect(chat.runError()).toMatchObject({ message: 'The model failed.' });
      expect(chat.draft()).toBe('');
      expect(chat.agent().messages.map((m) => m.content)).toEqual(['with pi']);
    });

    it('brings back the image and the unpinned chip of a prompt that pi refused', async () => {
      const chat = await make();
      const { of } = await import('rxjs');
      vi.spyOn(chat.agent(), 'run').mockImplementation((input) =>
        of(
          { type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId, input, metadata: named(false) },
          { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
          { type: EventType.RUN_ERROR, message: 'No API key.' },
        ),
      );
      vi.useRealTimers();
      chat.setDraft('what does this show?');
      chat.addChip({ kind: 'skill', name: 'alpha', scope: 'project' });
      chat.addChip({ kind: 'skill', name: 'beta', scope: 'user' });
      chat.togglePin({ kind: 'skill', name: 'alpha' });
      expect(await chat.addImages([new File(['test'], 'screenshot.png', { type: 'image/png' })])).toBe(true);
      await chat.submit();
      expect(chat.runError()).toMatchObject({ message: 'No API key.' });
      expect(chat.agent().messages).toEqual([]);
      expect(chat.draft()).toBe('what does this show?');
      expect(chat.images().map((image) => image.name)).toEqual(['screenshot.png']);
      expect(chat.chips().map((c) => [c.name, c.pinned])).toEqual([
        ['alpha', true],
        ['beta', false],
      ]);
    });

    it.each(['in another thread', 'beside a newer chip'])(
      'returns a refused chip only to the composer it left (%s)',
      async (meanwhile) => {
        const chat = await make();
        const run = vi.spyOn(chat.agent(), 'run');
        const { response, stream, emit } = fakeEventStream();
        const http = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
        try {
          chat.addChip({ kind: 'skill', name: 'alpha', scope: 'project' });
          chat.setDraft('use the skill');
          const sending = chat.submit();
          await settle();
          expect(run).toHaveBeenCalledOnce();
          expect(chat.chips()).toEqual([]);
          // The host is still checking the prompt when the user picks the next chip.
          if (meanwhile === 'beside a newer chip') chat.addChip({ kind: 'skill', name: 'beta', scope: 'user' });
          emit({ type: EventType.RUN_ERROR, message: 'busy', code: 'THREAD_ALREADY_RUNNING' });
          await settle();
          if (meanwhile === 'in another thread') {
            threads.open(thread('t2'));
            await settle();
            chat.addChip({ kind: 'skill', name: 'beta', scope: 'user' });
          }
          if (stream.desiredSize) stream.close();
          await settle();
          await sending;
          expect(chat.chips().map((c) => c.name)).toEqual(['beta']);
          if (meanwhile === 'in another thread') {
            expect(chat.draft()).toBe('');
            threads.open(thread('t1'));
            await settle();
            expect(chat.chips().map((c) => c.name)).toEqual(['alpha']);
          }
          expect(chat.draft()).toBe('use the skill');
        } finally {
          http.mockRestore();
        }
      },
    );

    it.each([
      { start: 'bare', taken: false },
      // A host from before receipts takes the prompt with the start that shows it.
      { start: 'accepted', taken: true },
    ])('rejoins a pi run after a $start start and EOF instead of sending again', async ({ taken }) => {
      const chat = await make();
      chat.requestDone(); // the replay of the thread is complete
      const run = vi.spyOn(chat.agent(), 'run');
      const { response, stream, emit } = fakeEventStream();
      const http = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
      try {
        chat.setDraft('a long task');
        const sent = chat.submit();
        await settle();
        const input = run.mock.calls[0][0];
        const { threadId, runId } = input;
        emit({ type: EventType.RUN_STARTED, threadId, runId, ...(taken && { input }) });
        await settle();
        expect(chat.promptActive()).toBe(true);
        // Pi names its entries itself, so the host's transcript cannot confirm the prompt.
        const { of } = await import('rxjs');
        const connect = vi.spyOn(chat.agent(), 'connect').mockReturnValueOnce(
          of(
            { type: EventType.RUN_STARTED, threadId, runId },
            {
              type: EventType.MESSAGES_SNAPSHOT,
              messages: [{ id: 'pi-entry', role: 'user', content: 'a long task' }],
            },
            { type: EventType.RUN_FINISHED, threadId, runId },
          ),
        );
        stream.close();
        await settle();
        await sent;
        expect(connect).toHaveBeenCalledOnce();
        expect(run).toHaveBeenCalledOnce();
        expect(chat.messages().map((m) => m.id)).toEqual(['pi-entry']);
        if (taken) {
          expect(chat.draft()).toBe('');
          expect(chat.runError()).toBeUndefined();
        } else {
          // Nothing says whether pi has the message: the draft is back, with the warning to look first.
          expect(chat.draft()).toBe('a long task');
          expect(chat.runError()?.message).toContain('before trying again');
        }
      } finally {
        http.mockRestore();
      }
    });

    it('does not offer forbidden permission controls on a Cloud ACP thread', async () => {
      const meta = document.createElement('meta');
      meta.name = 'pi-kit-cloud-host';
      meta.content = crypto.randomUUID();
      document.head.append(meta);
      try {
        threads.open({ ...acp('t1'), cloudAcp: true, harnessOptions: [mode, effort] });
        const chat = await make();
        chat.setDraft('hello');
        expect(chat.canSend()).toBe(true);
        expect(chat.agentOptions().map((option) => option.id)).toEqual([effort.id]);
      } finally {
        meta.remove();
      }
    });

    it.each(['error', 'stop'])('reports a pre-dispatch %s to the review caller', async (outcome) => {
      threads.open({ ...acp('t1'), harnessOptions: [mode] });
      const chat = await make();
      const { of } = await import('rxjs');
      vi.spyOn(chat.agent(), 'run').mockImplementation(({ threadId, runId }) =>
        of(
          { type: EventType.RUN_STARTED, threadId, runId },
          { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
          outcome === 'stop'
            ? { type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } }
            : { type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' },
        ),
      );
      chat.selectHarnessOption('mode', 'review');
      const review = [{ id: 'c1', file: 'a.ts', side: 'new' as const, line: 2, snippet: 'const a=1', text: 'fix' }];
      // The review store restores its comments only on rejection.
      await expect(chat.send({ text: 'review', images: [], fileRefs: [], review })).rejects.toThrow(
        outcome === 'stop' ? 'The run was stopped' : 'Unsupported agent setting.',
      );
      expect(chat.agent().messages).toEqual([]);
      expect(chat.harnessChanges()).toEqual({ mode: 'review' });
    });

    it.each(['error', 'stop'])('reports a confirmed %s to the review caller after a thread switch', async (outcome) => {
      threads.open({ ...acp('t1'), harnessOptions: [mode] });
      const chat = await make();
      const { Subject } = await import('rxjs');
      const events = new Subject<import('@ag-ui/core').BaseEvent>();
      const run = vi.spyOn(chat.agent(), 'run').mockReturnValue(events);
      chat.selectHarnessOption('mode', 'review');
      const review = [{ id: 'c1', file: 'a.ts', side: 'new' as const, line: 2, snippet: 'const a=1', text: 'fix' }];
      const sending = chat.send({ text: 'review', images: [], fileRefs: [], review });
      const result = expect(sending).rejects.toThrow(
        outcome === 'error' ? 'Unsupported agent setting.' : 'The run was stopped',
      );
      await settle();
      const { threadId, runId } = run.mock.calls[0][0];
      const refusal = [
        { type: EventType.RUN_STARTED, threadId, runId },
        { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
        outcome === 'stop'
          ? { type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } }
          : { type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' },
      ];
      for (const event of refusal) events.next(event);
      await settle();
      expect(chat.agent().messages).toEqual([]);
      if (outcome === 'error') expect(chat.runError()?.message).toBe('Unsupported agent setting.');
      else expect(chat.lastAborted()).toBe(true);
      // The refusal is known, but the response stream has not yet closed.
      threads.open(acp('t2'));
      await settle();
      events.complete();
      await settle();
      await result;
      expect(chat.runError()).toBeUndefined();
    });

    it.each([
      { seen: 'nothing', result: 'rejected' },
      { seen: 'a bare start', started: true, result: 'rejected' },
      { seen: 'the start with its message', started: true, prompt: true, result: 'sent' },
      // A transcript says nothing about the message unless the host names it there.
      { seen: 'its message in a transcript', started: true, kept: true, result: 'rejected' },
      { seen: 'a receipt for its message', started: true, receipt: true, result: 'sent' },
    ])('settles a review send as $result when the thread is left after $seen', async (at) => {
      threads.open(acp('t1'));
      const chat = await make();
      const { Subject } = await import('rxjs');
      const events = new Subject<import('@ag-ui/core').BaseEvent>();
      const run = vi.spyOn(chat.agent(), 'run').mockReturnValue(events);
      const review = [{ id: 'c1', file: 'a.ts', side: 'new' as const, line: 2, snippet: 'const a=1', text: 'fix' }];
      const sending = chat.send({ text: 'review', images: [], fileRefs: [], review, messageId: 'm1' }).then(
        () => 'sent',
        () => 'rejected',
      );
      await settle();
      const input = run.mock.calls[0][0];
      expect(input.messages.at(-1)?.id).toBe('m1');
      const { threadId, runId } = input;
      const started = { type: EventType.RUN_STARTED, threadId, runId, ...(at.prompt && { input }) };
      const snapshot = { type: EventType.MESSAGES_SNAPSHOT, messages: input.messages };
      if (at.started) events.next(started);
      if (at.kept) events.next(snapshot);
      if (at.receipt) events.next({ type: EventType.CUSTOM, name: 'pi.accepted', value: {}, metadata: named('m1') });
      await settle();
      threads.open(acp('t2'));
      await settle();
      expect(await sending).toBe(at.result);
    });

    it.each(['refused', 'aborted', 'confirmed'])(
      'keeps only unsent ACP drafts across navigation before the response closes (%s)',
      async (result) => {
        const first = { ...acp('t1'), harnessOptions: [mode] };
        threads.open(first);
        const chat = await make();
        const run = vi.spyOn(chat.agent(), 'run');
        const { response, stream, emit } = fakeEventStream();
        const http = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
        try {
          chat.selectHarnessOption('mode', 'review');
          chat.setDraft('only with approval');
          const sending = chat.submit();
          await settle();
          expect(run).toHaveBeenCalledOnce();
          const input = run.mock.calls[0][0];
          const { threadId, runId } = input;
          if (result === 'confirmed') emit({ type: EventType.RUN_STARTED, threadId, runId, input });
          if (result === 'refused')
            emit({ type: EventType.RUN_ERROR, message: 'busy', code: 'THREAD_ALREADY_RUNNING' });
          if (result === 'aborted') {
            emit({ type: EventType.RUN_STARTED, threadId, runId });
            emit({ type: EventType.MESSAGES_SNAPSHOT, messages: [] });
            emit({ type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } });
          }
          await settle();
          if (result === 'refused') expect(chat.runError()?.message).toBe('busy');
          if (result === 'aborted') expect(chat.lastAborted()).toBe(true);
          threads.open(acp('t2'));
          await settle();
          chat.setDraft('other draft');
          if (stream.desiredSize) stream.close();
          await settle();
          await sending;
          expect(chat.draft()).toBe('other draft');
          threads.open(first);
          await settle();
          expect(chat.draft()).toBe(result === 'confirmed' ? '' : 'only with approval');
          if (result !== 'confirmed') expect(chat.harnessChanges()).toEqual({ mode: 'review' });
        } finally {
          http.mockRestore();
        }
      },
    );

    it.each([
      ['bare', 'EOF'],
      ['accepted', 'EOF'],
      ['bare', 'disconnect'],
      ['accepted', 'disconnect'],
    ])('can start a new ACP run after %s start, %s and idle status', async (stage, end) => {
      threads.open({ ...acp('t1'), harnessOptions: [mode] });
      const chat = await make();
      const run = vi.spyOn(chat.agent(), 'run');
      const { response, stream, emit } = fakeEventStream();
      const http = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
      try {
        chat.setDraft('hello');
        const sent = chat.submit();
        await settle();
        const input = run.mock.calls[0][0];
        const { threadId, runId } = input;
        const start = { type: EventType.RUN_STARTED, threadId, runId, ...(stage === 'accepted' && { input }) };
        emit(start);
        await settle();
        expect(chat.promptActive()).toBe(true);
        if (end === 'EOF') stream.close();
        else stream.error(new TypeError('connection lost'));
        await settle();
        await sent;
        threads.pushStatus({
          type: 'state',
          id: threadId,
          state: idleState({ lastRunId: runId }),
        });
        await settle();
        await vi.advanceTimersByTimeAsync(1500);
        expect(chat.running()).toBe(false);
        expect(chat.waitingForAnswer()).toBe(false);
        chat.setDraft('another message');
        expect(chat.canSend()).toBe(true);
        const { of } = await import('rxjs');
        run.mockImplementationOnce((next) =>
          of(
            { type: EventType.RUN_STARTED, threadId, runId: next.runId, input: next },
            { type: EventType.RUN_FINISHED, threadId, runId: next.runId },
          ),
        );
        await chat.submit();
        await settle();
        expect(run).toHaveBeenCalledTimes(2);
      } finally {
        http.mockRestore();
      }
    });

    it('sends an ACP edit with its intent and forgets the draft once the backend took it', async () => {
      threads.open(acp('t1'));
      const { chat, run } = await makeBranching();
      chat.setDraft('edited');
      await chat.submit();
      expect(run).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ forwardedProps: { harnessOptions: {}, piKitBranch: intent } }),
      );
      expect(chat.draft()).toBe('');
      expect(port.cancelBranch).toHaveBeenCalledOnce();
    });

    it('allows a new branch from an unavailable ACP session', async () => {
      threads.open({ ...acp('t1'), historyOnly: true });
      const { chat, run } = await makeBranching();
      chat.setDraft('edited');
      await chat.submit();
      expect(run).toHaveBeenCalledOnce();
    });

    it('does not send if the pending branch changes during submission', async () => {
      threads.open(acp('t1'));
      const { chat, run } = await makeBranching();
      chat.setDraft('edited');
      port.commitBranch.mockImplementationOnce(async () => {
        port.branch.mockReturnValueOnce(undefined);
        return intent;
      });
      await chat.submit();
      expect(run).not.toHaveBeenCalled();
      expect(chat.draft()).toBe('edited');
    });

    it('keeps the draft and the pending branch when the backend refuses', async () => {
      threads.open(acp('t1'));
      const { chat } = await makeBranching(false);
      chat.setDraft('edited');
      await chat.submit();
      expect(chat.draft()).toBe('edited');
      expect(port.cancelBranch).not.toHaveBeenCalled();
      expect(chat.agent().messages.map((m) => m.id)).toEqual(['u1']);
    });

    it('keeps the Pi edit, skill and attachment when navigation produces no prompt acknowledgement', async () => {
      const { chat, run } = await makeBranching(false);
      vi.useRealTimers();
      chat.setDraft('preserve this edit');
      expect(chat.addChip({ kind: 'skill', name: 'alpha', scope: 'project' })).toBe(true);
      expect(await chat.addImages([new File(['test'], 'edit.png', { type: 'image/png' })])).toBe(true);
      await chat.submit();
      expect(run).toHaveBeenCalledOnce();
      expect(chat.draft()).toBe('preserve this edit');
      expect(chat.chips().map((c) => c.name)).toEqual(['alpha']);
      expect(chat.images().map((image) => image.name)).toEqual(['edit.png']);
      expect(port.cancelBranch).not.toHaveBeenCalled();
    });

    it('regenerates once for two clicks, with the original text', async () => {
      const { chat, run } = await makeBranching();
      await Promise.all([chat.regenerate('u1'), chat.regenerate('u1')]);
      expect(port.branchBefore).toHaveBeenCalledOnce();
      expect(run).toHaveBeenCalledOnce();
      expect(run.mock.calls[0][0]).toMatchObject({ forwardedProps: { piKitBranch: intent } });
      expect(run.mock.calls[0][0].agent.messages.at(-1)?.content).toBe('again');
    });

    it('warns when the host does not confirm a regenerated prompt', async () => {
      const { chat, run } = await makeBranching();
      // The stream ends before the host says anything about the message.
      run.mockResolvedValueOnce({ newMessages: [], result: undefined });
      await chat.regenerate('u1');
      expect(run).toHaveBeenCalledOnce();
      expect(chat.runError()?.message).toContain('before trying again');
      expect(chat.agent().messages.map((m) => m.id)).toEqual(['u1']);
    });

    it('keeps a second branch protected when the previous run finishes after its acknowledgement', async () => {
      const { chat, run } = await makeBranching();
      const acknowledge = run.getMockImplementation()!;
      let finish!: () => void;
      const running = new Promise<void>((resolve) => (finish = resolve));
      run.mockImplementationOnce(async (request) => {
        const result = await acknowledge(request);
        await running;
        return result;
      });
      const first = chat.regenerate('u1');
      await settle();
      let resume!: () => void;
      port.branchBefore.mockReturnValueOnce(new Promise((resolve) => (resume = () => resolve(intent))));
      const second = chat.regenerate('u1');
      expect(port.branchBefore).toHaveBeenCalledTimes(2);
      finish();
      await first;
      const duplicate = chat.regenerate('u1');
      resume();
      await Promise.all([second, duplicate]);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('does not regenerate after a cancelled branch or in another thread', async () => {
      const { chat, run } = await makeBranching();
      port.branchBefore.mockRejectedValueOnce(new Error('cancelled'));
      await chat.regenerate('u1');
      expect(chat.notices().at(-1)?.text).toContain('cancelled');
      let finish!: () => void;
      port.branchBefore.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(undefined))));
      const regenerating = chat.regenerate('u1');
      threads.open(acp('t2'));
      await settle();
      finish();
      await regenerating;
      expect(run).not.toHaveBeenCalled();
    });

    it('drops the fallback of a recall that finishes over a newer draft', async () => {
      const { chat } = await makeBranching();
      let finish!: () => void;
      port.recallLast.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(false))));
      chat.handleKey(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }));
      expect(port.recallLast).toHaveBeenCalled();
      threads.open(acp('t2'));
      await settle();
      chat.setDraft('new thread draft');
      finish();
      await settle();
      await settle();
      expect(chat.draft()).toBe('new thread draft');
    });
  });

  it('queues a return to the displayed model while another model is being saved', async () => {
    const chat = await make();
    let finish!: (value: SessionStats) => void;
    api.setModel.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    api.setModel.mockResolvedValueOnce(stats());
    const first = chat.chooseModel({ provider: 'anthropic', id: 'sonnet' });
    const second = chat.chooseModel({ provider: 'anthropic', id: 'opus' });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.setModel).toHaveBeenCalledTimes(1);
    finish(stats({ model: { provider: 'anthropic', id: 'sonnet', name: 'Sonnet' } }));
    await Promise.all([first, second]);
    expect(api.setModel).toHaveBeenCalledTimes(2);
    expect(api.setModel).toHaveBeenLastCalledWith('t1', { provider: 'anthropic', modelId: 'opus' });
    expect(chat.model()?.id).toBe('opus');
  });
  describe('contextual follow-ups', () => {
    beforeEach(() => api.queueSnapshot.mockResolvedValue({ steering: [], followUp: [] }));
    afterEach(() => api.queueSnapshot.mockResolvedValue({ steering: ['a'], followUp: ['b'] }));
    const show = () => {
      const selected = threads.selected()!;
      threads.open({
        ...selected,
        state: {
          ...selected.state,
          lastRun: 'finished',
          suggestions: [{ id: 42, kind: 'prompt', target: 'opaque', text: 'Compare the reviewer reports' }],
        },
      });
    };

    it('Right Arrow inserts an editable draft and never sends it', async () => {
      const chat = await make();
      chat.requestDone();
      show();
      expect(chat.followUp()?.id).toBe(42);
      const event = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
      expect(chat.handleKey(event)).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(event.defaultPrevented).toBe(true);
      expect(api.acceptFollowUp).toHaveBeenCalledWith(42);
      expect(chat.draft()).toBe('Compare the reviewer reports');
      expect(api.queue).not.toHaveBeenCalled();
      expect(chat.followUp()).toBeUndefined();
    });

    it('Escape dismisses the prediction and typing hides it', async () => {
      const chat = await make();
      chat.requestDone();
      show();
      chat.setDraft('My own request');
      expect(chat.followUp()).toBeUndefined();
      chat.setDraft('');
      expect(chat.followUp()).toBeDefined();
      chat.handleKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      await vi.advanceTimersByTimeAsync(0);
      expect(chat.followUp()).toBeUndefined();
      expect(api.dismissFollowUp).toHaveBeenCalledWith(42);
    });

    it('Enter on an empty editor does not accept or send ghost text', async () => {
      const chat = await make();
      chat.requestDone();
      show();
      chat.handleKey(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
      await vi.advanceTimersByTimeAsync(0);
      expect(chat.draft()).toBe('');
      expect(api.acceptFollowUp).not.toHaveBeenCalled();
      expect(api.queue).not.toHaveBeenCalled();
    });

    it('an acceptance roundtrip cannot replace a draft typed and cleared meanwhile', async () => {
      const chat = await make();
      chat.requestDone();
      show();
      let release!: () => void;
      api.acceptFollowUp.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      const accepting = chat.acceptFollowUp();
      await vi.advanceTimersByTimeAsync(0);
      chat.setDraft('My own text');
      chat.setDraft('');
      release();
      await accepting;
      expect(chat.draft()).toBe('');
    });

    it('does not insert a suggestion after the user selects another thread', async () => {
      const chat = await make();
      chat.requestDone();
      show();
      let release!: () => void;
      api.acceptFollowUp.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      const accepting = chat.acceptFollowUp();
      await vi.advanceTimersByTimeAsync(0);
      threads.open(thread('t2'));
      TestBed.tick();
      release();
      await accepting;
      expect(chat.draft()).toBe('');
    });
  });
});
