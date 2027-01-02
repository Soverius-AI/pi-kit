import type { ModelInfo, ModelList } from '@pi-kit/protocol';
import { REMOTE_COMMAND_RETRY_WINDOW_MS, type RemoteCommand } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandReplay } from './command-replay';
import { HostCommands } from './host-commands';
import { Connector } from './testing/connector';
import { FakeBackend } from './testing/fake-backend';
import { Tree } from './testing/tree';

class Catalog {
  static readonly route = 'GET /api/models?thread=thread-1';
  static readonly managedRoute = 'POST /api/internal/cloud/models';
  static readonly list: ModelList = {
    models: [Catalog.model('anthropic', 'claude'), Catalog.model('openai', 'gpt'), Catalog.model('local', 'llama')],
    providers: [
      { id: 'anthropic', name: 'Anthropic', kind: 'api-key' },
      { id: 'openai', name: 'OpenAI', kind: 'subscription' },
      { id: 'local', name: 'Local', kind: 'local', address: '127.0.0.1:8080' },
    ],
    current: { provider: 'openai', id: 'gpt' },
    thinkingLevel: 'medium',
    thinkingLevels: ['off', 'medium'],
    pinned: [
      { provider: 'anthropic', id: 'claude' },
      { provider: 'openai', id: 'gpt', thinkingLevel: 'high' },
    ],
    defaults: { provider: 'anthropic', id: 'claude' },
  };
  static readonly open = {
    status: 'models',
    catalog: {
      ...Catalog.list,
      providers: [
        { id: 'anthropic', name: 'Anthropic', kind: 'api-key' },
        { id: 'openai', name: 'OpenAI', kind: 'subscription' },
        { id: 'local', name: 'Local', kind: 'local' },
      ],
      defaults: {},
    },
  };
  static readonly keyedAndLocal = {
    status: 'models',
    catalog: {
      ...Catalog.list,
      models: [Catalog.model('anthropic', 'claude'), Catalog.model('local', 'llama')],
      providers: [
        { id: 'anthropic', name: 'Anthropic', kind: 'api-key' },
        { id: 'local', name: 'Local', kind: 'local' },
      ],
      current: null,
      pinned: [{ provider: 'anthropic', id: 'claude' }],
      defaults: {},
    },
  };
  static readonly anthropicOnly = {
    status: 'models',
    catalog: {
      ...Catalog.list,
      models: [Catalog.model('anthropic', 'claude')],
      providers: [{ id: 'anthropic', name: 'Anthropic', kind: 'api-key' }],
      current: null,
      pinned: [{ provider: 'anthropic', id: 'claude' }],
      defaults: {},
    },
  };

  static model(provider: string, id: string): ModelInfo {
    return { provider, id, name: id, contextWindow: 200_000, reasoning: true, levels: ['off', 'medium'] };
  }

  static setModel(): Extract<RemoteCommand, { type: 'setModel' }> {
    return {
      type: 'setModel',
      threadId: Connector.thread,
      operationId: randomUUID(),
      provider: 'anthropic',
      modelId: 'claude',
    };
  }
}

class Archive {
  static readonly route = 'PATCH /api/threads/thread-1';

  static command(archived: boolean): Extract<RemoteCommand, { type: 'archive' }> {
    return { type: 'archive', threadId: Connector.thread, operationId: randomUUID(), archived };
  }
}

class Stop {
  static readonly route = 'POST /api/copilotkit/agent/pi/stop/thread-1';
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('HostCommands thread guards', () => {
  const running = { activity: 'running', run: 'run-9' } as const;
  const waiting = { activity: 'waiting', dialog: Connector.dialog } as const;
  const pending = { activity: 'idle', dialog: Connector.dialog } as const;
  const prompt = (connector: Connector) => connector.prompt();
  const answer = (connector: Connector) => connector.answer();
  const archive = () => Archive.command(true);
  const stop = (): RemoteCommand => ({ type: 'stop', threadId: Connector.thread, runId: 'run-9' });
  const busy = 'This thread is already working or waiting for an answer.';
  const dismissed = 'This approval has already been answered or dismissed.';
  const finish = 'Stop the run or answer the pending request first.';
  const active = 'Finish the active run before archiving this session.';

  it.each([
    ['prompt during dialog', waiting, prompt, busy],
    ['answer for another dialog', { ...waiting, dialog: { ...Connector.dialog, id: 'dialog-2' } }, answer, dismissed],
    ['answer without dialog', { activity: 'idle', dialog: null }, answer, dismissed],
    ['stop for an older run', { ...running, run: 'run-10' }, stop, 'That run is no longer active.'],
    ['model change during run', running, Catalog.setModel, finish],
    ['model change with pending dialog', pending, Catalog.setModel, finish],
    ['branch switch during run', running, () => Tree.switchTo('b1x-end'), finish],
    ['archive during run', running, archive, active],
    ['archive with pending dialog', pending, archive, active],
  ] as const)('rejects %s after the thread lookup', async (_, state, command, message) => {
    const connector = await Connector.start();
    connector.thread(state);
    await expect(connector.run(command(connector))).resolves.toEqual({ status: 'rejected', message });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });
});

describe('HostCommands prompt', () => {
  it.each([
    ['personal', false, Connector.posted, undefined],
    ['enrolled', true, Connector.keyed, Connector.policy],
  ] as const)(
    'uses the operation id for run and message, with %s host headers and policy',
    async (_, managed, headers, policy) => {
      const connector = await Connector.start({ managed });
      connector.thread().backend.reply(Connector.runRoute, Connector.started());
      const command = connector.prompt();
      await expect(connector.run(command, policy)).resolves.toEqual({ status: 'accepted' });
      expect(connector.backend.requests).toEqual([
        { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
        {
          method: 'POST',
          path: '/api/copilotkit/agent/pi/run',
          headers,
          body: Connector.input(command.operationId, {
            messages: [{ id: command.operationId, role: 'user', content: 'run the tests' }],
            ...(policy && { piKitRemoteTeamPolicy: policy }),
          }),
        },
      ]);
      expect(connector.usage.all).toEqual([]);
    },
  );

  it('accepts images and a branch point in a reply to a prose question', async () => {
    const connector = await Connector.start();
    connector
      .thread({ activity: 'waiting', question: 'Which file?' }, { harness: { kind: 'pi' } })
      .backend.reply(Connector.runRoute, Connector.started());
    const command = connector.prompt({ images: [{ mimeType: 'image/png', data: 'AAAA' }], branchFrom: 'entry-7' });
    await expect(connector.run(command)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Connector.runRoute)[0].body).toEqual(
      Connector.input(command.operationId, {
        forwardedProps: { piKitBranchFrom: 'entry-7' },
        messages: [
          {
            id: command.operationId,
            role: 'user',
            content: [
              { type: 'text', text: 'run the tests' },
              { type: 'image', source: { type: 'data', mimeType: 'image/png', value: 'AAAA' } },
            ],
          },
        ],
      }),
    );
  });

  it('refuses a prompt without the team policy on an enrolled host, with the code of a refused run policy, and starts nothing', async () => {
    const connector = await Connector.start({ managed: true });
    connector.thread();
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'This computer runs Cloud prompts only under the team policy.',
      code: 'host.run-policy-refused',
    });
    expect(connector.backend.sent(Connector.runRoute)).toEqual([]);
  });

  it.each([
    { reason: 'stream ends', event: { type: 'STATE_SNAPSHOT' }, message: 'The host did not start this operation.' },
    {
      reason: 'RUN_ERROR arrives',
      event: { type: 'RUN_ERROR', message: 'model exploded' },
      message: 'The host could not start this operation.',
    },
  ])('rejects when $reason before RUN_STARTED', async ({ event, message }) => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, FakeBackend.events(event));
    await expect(connector.run(connector.prompt())).resolves.toEqual({ status: 'rejected', message });
  });
});

describe('HostCommands answer', () => {
  it('resumes the pending dialog under the operation id, without a message or the team policy', async () => {
    const connector = await Connector.start({ managed: true });
    connector.thread({ activity: 'waiting', dialog: Connector.dialog });
    connector.backend.reply(Connector.runRoute, Connector.started());
    const command = connector.answer();
    await expect(connector.run(command, Connector.policy)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/run',
        headers: Connector.keyed,
        body: Connector.input(command.operationId, {
          resume: [{ interruptId: 'dialog-1', status: 'resolved', payload: { confirmed: true } }],
        }),
      },
    ]);
  });
});

describe('HostCommands stop', () => {
  it.each([
    ['named', true, { runId: 'run-9' }, Connector.policy],
    ['unnamed', false, {}, undefined],
  ] as const)('stops the %s active run', async (_, managed, body, policy) => {
    const connector = await Connector.start({ managed });
    connector.thread({ activity: 'running', run: 'run-9' }).backend.reply(Stop.route, FakeBackend.json({}));
    await expect(connector.run({ type: 'stop', threadId: Connector.thread, ...body }, policy)).resolves.toEqual({
      status: 'accepted',
    });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      { method: 'POST', path: '/api/copilotkit/agent/pi/stop/thread-1', headers: Connector.posted, body },
    ]);
  });
});

describe('HostCommands models', () => {
  const command: RemoteCommand = { type: 'models', threadId: Connector.thread };

  it('limits the personal catalog to team and local providers under policy', async () => {
    const connector = await Connector.start();
    connector.backend.reply(Catalog.route, FakeBackend.json(Catalog.list));
    await expect(connector.run(command, Connector.policy)).resolves.toEqual(Catalog.keyedAndLocal);
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/models?thread=thread-1', headers: Connector.bearer },
    ]);
  });

  it.each([
    ['with', Connector.policy, Catalog.keyedAndLocal],
    ['without', { requiredSkills: [], keys: {} }, Catalog.open],
  ])('uses the managed endpoint %s provider keys', async (_, policy, expected) => {
    const connector = await Connector.start({ managed: true });
    connector.backend.reply(Catalog.managedRoute, FakeBackend.json(Catalog.list));
    await expect(connector.run(command, policy)).resolves.toEqual(expected);
    expect(connector.backend.requests).toEqual([
      { method: 'POST', path: '/api/internal/cloud/models', headers: Connector.keyed, body: { policy, command } },
    ]);
  });

  it('drops a provider without a team key that the computer does not report as local', async () => {
    const connector = await Connector.start({ managed: true });
    const providers = Catalog.list.providers.map((provider) =>
      provider.id === 'local' ? { id: 'local', name: 'Local', kind: 'other' as const } : provider,
    );
    connector.backend.reply(Catalog.managedRoute, FakeBackend.json({ ...Catalog.list, providers }));
    await expect(connector.run(command, Connector.policy)).resolves.toEqual(Catalog.anthropicOnly);
  });

  it('returns at most 1000 models and 1000 pinned models', async () => {
    const connector = await Connector.start();
    const models = Array.from({ length: 1001 }, (_, index) => Catalog.model('anthropic', `model-${index}`));
    const pinned = models.map(({ provider, id }) => ({ provider, id }));
    connector.backend.reply(Catalog.route, FakeBackend.json({ ...Catalog.list, models, pinned }));
    await expect(connector.run(command)).resolves.toEqual({
      status: 'models',
      catalog: { ...Catalog.open.catalog, models: models.slice(0, 1000), pinned: pinned.slice(0, 1000) },
    });
  });
});

describe('HostCommands setModel', () => {
  it('patches the model of an idle thread and returns the refreshed catalog', async () => {
    const connector = await Connector.start();
    connector
      .thread()
      .backend.reply('PATCH /api/threads/thread-1/model', FakeBackend.json({}))
      .reply(Catalog.route, FakeBackend.json(Catalog.list));
    await expect(connector.run(Catalog.setModel())).resolves.toEqual(Catalog.open);
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'PATCH',
        path: '/api/threads/thread-1/model',
        headers: Connector.posted,
        body: { provider: 'anthropic', modelId: 'claude' },
      },
      { method: 'GET', path: '/api/models?thread=thread-1', headers: Connector.bearer },
    ]);
  });

  it.each([
    ['anthropic', 'claude', Catalog.list.current, null],
    ['local', 'llama', { provider: 'local', id: 'llama' }, { provider: 'local', id: 'llama' }],
  ])('hands %s model changes to the managed endpoint', async (provider, modelId, current, expected) => {
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Catalog.managedRoute, FakeBackend.json({ ...Catalog.list, current }));
    const command = { ...Catalog.setModel(), provider, modelId };
    await expect(connector.run(command, Connector.policy)).resolves.toEqual({
      status: 'models',
      catalog: { ...Catalog.keyedAndLocal.catalog, current: expected },
    });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/internal/cloud/models',
        headers: Connector.keyed,
        body: { policy: Connector.policy, command },
      },
    ]);
  });
});

describe('HostCommands branches', () => {
  it('keeps the last 60 turns of a long session', async () => {
    const connector = await Connector.start();
    const rows = Array.from({ length: 70 }, (_, index) =>
      Tree.row(`t${index + 1}`, index ? `t${index}` : 'root', index + 1),
    );
    connector.backend.reply(Tree.route, FakeBackend.json(Tree.session(rows)));
    const result = await connector.run({ type: 'branches', threadId: Connector.thread });
    expect(result).toEqual({
      status: 'branches',
      branches: rows.slice(-60).map(({ id, turn }) => ({ id, turn, index: 0, count: 1 })),
    });
  });
});

describe('HostCommands switchBranch', () => {
  it('navigates an idle thread to the end of a sibling branch', async () => {
    const connector = await Connector.start();
    connector
      .thread()
      .backend.reply(Tree.route, FakeBackend.json(Tree.forked))
      .reply(Tree.navigateRoute, FakeBackend.json({ cancelled: false }));
    await expect(connector.run(Tree.switchTo('b1x-end'))).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      { method: 'GET', path: '/api/threads/thread-1/tree', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/threads/thread-1/navigate',
        headers: Connector.posted,
        body: { targetId: 'b1x-end' },
      },
    ]);
  });

  it('rejects stale targets before navigation and reports cancelled switches for valid targets', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Tree.route, FakeBackend.json(Tree.forked));
    await expect(connector.run(Tree.switchTo('b1-end'))).resolves.toEqual({
      status: 'rejected',
      message: 'This branch has changed. Refresh the session and try again.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute, Tree.route]);
    connector.backend.reply(Tree.navigateRoute, FakeBackend.json({ cancelled: true }));
    await expect(connector.run(Tree.switchTo('b3-end'))).resolves.toEqual({
      status: 'rejected',
      message: 'The host cancelled the branch switch.',
    });
  });
});

describe('HostCommands replay window', () => {
  it.each(['prompt', 'answer'] as const)('sends a repeated %s once per operation id', async (kind) => {
    const connector = await Connector.start();
    connector.thread(kind === 'answer' ? { activity: 'waiting', dialog: Connector.dialog } : {});
    connector.backend.reply(Connector.runRoute, Connector.started());
    const command = connector[kind]();
    const first = connector.run(command);
    const second = connector.run({ ...command });
    await expect(first).resolves.toEqual({ status: 'accepted' });
    await expect(second).resolves.toEqual({ status: 'accepted' });
    connector.thread();
    await expect(connector.run({ ...command })).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.log).toEqual([Connector.threadRoute, Connector.runRoute]);
  });

  it.each([
    {
      name: 'answered the thread lookup with a server error',
      failed: FakeBackend.json({ message: 'backend detail' }, 500),
      message: 'The host rejected the command.',
    },
    {
      name: 'answered the thread lookup with something that is not JSON',
      parseError: true,
      failed: FakeBackend.text('<html>proxy</html>'),
      message: 'The host could not perform the operation.',
    },
  ])(
    'lets a retry under the same operation id through after the backend $name',
    async ({ failed, message, parseError }) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const connector = await Connector.start();
      connector.backend.reply(Connector.threadRoute, failed);
      const command = connector.prompt();
      await expect(connector.run(command)).resolves.toEqual({ status: 'rejected', message });
      connector.thread().backend.reply(Connector.runRoute, Connector.started());
      await expect(connector.run(command)).resolves.toEqual({ status: 'accepted' });
      if (parseError) expect(logged.mock.calls).toEqual([['[remote-connector] command: invalid JSON']]);
      expect(connector.backend.log).toEqual([Connector.threadRoute, Connector.threadRoute, Connector.runRoute]);
    },
  );

  it('lets a retry through after the backend answered the run request with a server error', async () => {
    const connector = await Connector.start();
    connector
      .thread()
      .backend.reply(Connector.runRoute, FakeBackend.json({ message: 'backend detail' }, 500), Connector.started());
    const command = connector.prompt();
    await expect(connector.run(command)).resolves.toEqual({
      status: 'rejected',
      message: 'The host rejected the command.',
    });
    await expect(connector.run(command)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(2);
  });

  it.each([
    {
      name: 'the backend does not know the thread',
      refused: FakeBackend.json({ message: 'Not found' }, 404),
      message: 'The thread no longer exists on this host.',
    },
    {
      name: 'the thread is running',
      refused: FakeBackend.json({ state: { activity: 'running', run: 'run-9', question: null, dialog: null } }),
      message: 'This thread is already working or waiting for an answer.',
    },
  ])('replays the rejection without asking the backend again when $name', async ({ refused, message }) => {
    const connector = await Connector.start();
    connector.backend.reply(Connector.threadRoute, refused);
    const command = connector.prompt();
    await expect(connector.run(command)).resolves.toEqual({ status: 'rejected', message });
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
    await expect(connector.run(command)).resolves.toEqual({ status: 'rejected', message });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });

  it('does not send a prompt again when its run request got an answer it could not read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const connector = await Connector.start();
    connector
      .thread()
      .backend.reply(Connector.runRoute, FakeBackend.text('data: not json\n\n', 200, 'text/event-stream'));
    const command = connector.prompt();
    const unconfirmed = { status: 'rejected', message: 'The host could not perform the operation.' };
    await expect(connector.run(command)).resolves.toEqual(unconfirmed);
    connector.backend.reply(Connector.runRoute, Connector.started());
    await expect(connector.run(command)).resolves.toEqual(unconfirmed);
    expect(connector.backend.log).toEqual([Connector.threadRoute, Connector.runRoute]);
  });

  it('rejects conflicting reuse and forgets the operation when its replay window expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
    const command = connector.prompt();
    await connector.run(command);
    await expect(connector.run({ ...command, text: 'something else' })).resolves.toEqual({
      status: 'rejected',
      message: 'This operation ID was already used for a different command.',
    });
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
    vi.setSystemTime(Date.now() + REMOTE_COMMAND_RETRY_WINDOW_MS - 1);
    await connector.run(command);
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    await expect(connector.run(command)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(2);
  });

  it('replays archive commands and repeats commands without an operation id', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Archive.route, FakeBackend.json({})).reply(Stop.route, FakeBackend.json({}));
    const archive = Archive.command(true);
    await expect(connector.run(archive)).resolves.toEqual({ status: 'accepted' });
    await connector.run(archive);
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      { method: 'PATCH', path: '/api/threads/thread-1', headers: Connector.posted, body: { archived: true } },
    ]);
    await connector.run({ type: 'stop', threadId: Connector.thread });
    await connector.run({ type: 'stop', threadId: Connector.thread });
    expect(connector.backend.sent(Archive.route)).toHaveLength(1);
    expect(connector.backend.sent(Stop.route)).toHaveLength(2);
  });

  it('frees replay capacity at the end of the window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const replay = new CommandReplay();
    const perform = async () => ({ result: { status: 'accepted' as const }, settled: true });
    const send = () =>
      replay.run({ type: 'prompt', threadId: Connector.thread, operationId: randomUUID(), text: 'test' }, perform);
    for (let i = 0; i < 1000; i++) expect((await send()).status).toBe('accepted');
    await expect(send()).resolves.toEqual({ status: 'rejected', message: 'Too many recent operations on this host.' });
    vi.setSystemTime(Date.now() + REMOTE_COMMAND_RETRY_WINDOW_MS);
    await expect(send()).resolves.toEqual({ status: 'accepted' });
  });
});

const restricted = [
  { name: 'prompt', command: (connector: Connector): RemoteCommand => connector.prompt() },
  { name: 'setModel', command: (): RemoteCommand => Catalog.setModel() },
  { name: 'switchBranch', command: (): RemoteCommand => Tree.switchTo('b1x-end') },
];

describe('HostCommands without --control', () => {
  it.each([
    ...restricted,
    { name: 'answer', command: (connector: Connector): RemoteCommand => connector.answer() },
    { name: 'stop', command: (): RemoteCommand => ({ type: 'stop', threadId: Connector.thread }) },
    { name: 'archive', command: (): RemoteCommand => Archive.command(true) },
  ])('rejects $name after looking the thread up', async ({ command }) => {
    const connector = await Connector.start({ control: false });
    connector.thread({ activity: 'waiting', run: 'run-9', dialog: Connector.dialog });
    await expect(connector.run(command(connector))).resolves.toEqual({
      status: 'rejected',
      message: 'Remote commands are disabled on this host.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });

  it('still serves the read-only commands', async () => {
    const connector = await Connector.start({ control: false });
    connector
      .thread()
      .transcript({ messages: [{ id: 'u1', role: 'user', content: 'hello' }] })
      .backend.reply(Catalog.route, FakeBackend.json(Catalog.list))
      .reply(Tree.route, FakeBackend.json(Tree.forked));
    await expect(connector.run({ type: 'transcript', threadId: Connector.thread })).resolves.toMatchObject({
      status: 'transcript',
    });
    const before = connector.backend.requests.length;
    await expect(connector.run({ type: 'models', threadId: Connector.thread })).resolves.toEqual(Catalog.open);
    await expect(connector.run({ type: 'branches', threadId: Connector.thread })).resolves.toEqual({
      status: 'branches',
      branches: Tree.branches,
    });
    expect(connector.backend.requests.slice(before)).toEqual([
      { method: 'GET', path: '/api/models?thread=thread-1', headers: Connector.bearer },
      { method: 'GET', path: '/api/threads/thread-1/tree', headers: Connector.bearer },
    ]);
  });
});

describe('HostCommands local engines', () => {
  const harness = { kind: 'acp', agentId: 'freehand' } as const;
  it.each(restricted)(
    'refuses $name on an ACP thread, even from a stale client, and dispatches nothing',
    async ({ command }) => {
      const connector = await Connector.start();
      connector.thread({}, { harness });
      await expect(connector.run(command(connector))).resolves.toEqual({
        status: 'rejected',
        message: HostCommands.localEngine,
      });
      expect(connector.backend.log).toEqual([Connector.threadRoute]);
    },
  );

  it('requires both the current team grant and an enrolled ACP thread for a text prompt', async () => {
    const connector = await Connector.start({ managed: true });
    const team = { keys: {}, requiredSkills: [], acpAllowed: true as const };
    connector.thread({}, { harness });
    expect((await connector.run(connector.prompt(), team)).status).toBe('rejected');
    connector.thread({}, { harness, cloudAcp: true }).backend.reply(Connector.runRoute, Connector.started());
    expect((await connector.run(connector.prompt(), { keys: {}, requiredSkills: [] })).status).toBe('rejected');
    expect((await connector.run(connector.prompt(), team)).status).toBe('accepted');
    expect((await connector.run(Catalog.setModel(), team)).status).toBe('rejected');
  });

  it('still stops, answers and archives a local engine thread', async () => {
    const connector = await Connector.start();
    connector
      .thread({ activity: 'waiting', run: 'run-9', dialog: Connector.dialog }, { harness })
      .backend.reply(Stop.route, FakeBackend.json({}))
      .reply(Connector.runRoute, Connector.started())
      .reply(Archive.route, FakeBackend.json({}));
    await expect(connector.run({ type: 'stop', threadId: Connector.thread, runId: 'run-9' })).resolves.toEqual({
      status: 'accepted',
    });
    await expect(connector.run(connector.answer())).resolves.toEqual({ status: 'accepted' });
    connector.thread({ activity: 'running', run: 'run-9', dialog: Connector.dialog }, { harness });
    await expect(connector.run(Archive.command(false))).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Stop.route)).toHaveLength(1);
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
    expect(connector.backend.sent(Archive.route).map(({ body }) => body)).toEqual([{ archived: false }]);
  });
});

describe('HostCommands backend failures', () => {
  it.each([{ status: 401, managed: true, message: 'The host rejected the command.' }])(
    'maps a $status from the backend (enrolled: $managed) to "$message"',
    async ({ status, managed, message }) => {
      const connector = await Connector.start({ managed });
      connector.backend.reply(Connector.threadRoute, FakeBackend.json({ message: 'backend detail' }, status));
      await expect(connector.run(connector.prompt())).resolves.toEqual({ status: 'rejected', message });
    },
  );

  const { statusCode, message, error, code } = Connector.policyRefusal;
  it('recognizes the policy code in a reworded 403', async () => {
    const body = { statusCode, message: 'Reworded.', code };
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Connector.runRoute, FakeBackend.json(body, 403));
    await expect(connector.run(connector.prompt(), Connector.policy)).resolves.toEqual({
      status: 'rejected',
      message: 'Managed team policy has not been enabled on the host.',
      code: 'host.run-policy-refused',
    });
  });

  it.each([
    { name: 'policy wording without a code', reply: FakeBackend.json({ statusCode, message, error }, 403) },
    { name: 'unknown code', reply: FakeBackend.json({ message: 'backend detail', code: 'host.later' }, 403) },
    { name: 'unreadable body', reply: FakeBackend.text('Forbidden', 403) },
  ])('returns a generic rejection for 403 with $name', async ({ reply }) => {
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Connector.runRoute, reply);
    const result = await connector.run(connector.prompt(), Connector.policy);
    expect(result).toEqual({ status: 'rejected', message: 'The host rejected the command.' });
    expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty('code');
  });

  it('hides fetch errors on reads and retries a failed write with the same operation id', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const connector = await Connector.start({ reachable: false });
    const prompt = connector.prompt();
    const commands: RemoteCommand[] = [{ type: 'models', threadId: Connector.thread }, prompt, prompt];
    for (const command of commands) {
      await expect(connector.run(command)).resolves.toEqual({
        status: 'rejected',
        message: 'The host could not perform the operation.',
      });
    }
    expect(logged.mock.calls).toEqual(
      commands.map(() => [expect.stringMatching(/^\[remote-connector\] command: fetch failed/)]),
    );
  });

  it('hides schema details when the backend answers with an unexpected shape', async () => {
    const connector = await Connector.start();
    connector.backend.reply(Connector.threadRoute, FakeBackend.json({ state: { activity: 'sleeping' } }));
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'The host could not perform the operation.',
    });
  });
});
