import type { ModelInfo, ModelList } from '@pi-kit/protocol';
import { REMOTE_COMMAND_RETRY_WINDOW_MS, type RemoteCommand } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

describe('HostCommands prompt', () => {
  it('starts a run whose run id and message id are the operation id, and accepts on a start that takes the message', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
    const command = connector.prompt();
    await expect(connector.run(command)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/run',
        headers: Connector.posted,
        body: Connector.input(command.operationId, {
          messages: [{ id: command.operationId, role: 'user', content: 'run the tests' }],
        }),
      },
    ]);
  });

  it('sends images as content parts and the branch point as a forwarded prop', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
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

  it('adds the connector key header and the team policy on an enrolled host', async () => {
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
    const command = connector.prompt();
    await expect(connector.run(command, Connector.policy)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/run',
        headers: Connector.keyed,
        body: Connector.input(command.operationId, {
          messages: [{ id: command.operationId, role: 'user', content: 'run the tests' }],
          piKitRemoteTeamPolicy: Connector.policy,
        }),
      },
    ]);
    expect(connector.usage.all).toEqual([]);
  });

  it.each([
    { name: 'running', state: { activity: 'running' as const, run: 'run-9' } },
    { name: 'waiting on a dialog', state: { activity: 'waiting' as const, dialog: Connector.dialog } },
  ])('rejects a prompt for a thread that is $name without starting a run', async ({ state }) => {
    const connector = await Connector.start();
    connector.thread(state);
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'This thread is already working or waiting for an answer.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });

  it('accepts a prompt for a thread that waits on a question in prose', async () => {
    const connector = await Connector.start();
    connector.thread({ activity: 'waiting', question: 'Which file?' });
    connector.backend.reply(Connector.runRoute, Connector.started());
    await expect(connector.run(connector.prompt())).resolves.toEqual({ status: 'accepted' });
  });

  it('rejects when the run stream ends before RUN_STARTED', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, FakeBackend.events({ type: 'STATE_SNAPSHOT' }));
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'The host did not start this operation.',
    });
  });

  it('rejects when the run stream reports RUN_ERROR first', async () => {
    const connector = await Connector.start();
    connector
      .thread()
      .backend.reply(Connector.runRoute, FakeBackend.events({ type: 'RUN_ERROR', message: 'model exploded' }));
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'The host could not start this operation.',
    });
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

  it.each([
    { name: 'another dialog is pending', dialog: { id: 'dialog-2', method: 'confirm' as const } },
    { name: 'no dialog is pending', dialog: null },
  ])('rejects an answer when $name', async ({ dialog }) => {
    const connector = await Connector.start();
    connector.thread({ activity: dialog ? 'waiting' : 'idle', dialog });
    await expect(connector.run(connector.answer())).resolves.toEqual({
      status: 'rejected',
      message: 'This approval has already been answered or dismissed.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });
});

describe('HostCommands stop', () => {
  it('stops the named run when it is the active one', async () => {
    const connector = await Connector.start({ managed: true });
    connector.thread({ activity: 'running', run: 'run-9' }).backend.reply(Stop.route, FakeBackend.json({}));
    await expect(
      connector.run({ type: 'stop', threadId: Connector.thread, runId: 'run-9' }, Connector.policy),
    ).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/stop/thread-1',
        headers: Connector.posted,
        body: { runId: 'run-9' },
      },
    ]);
  });

  it('stops whatever runs when no run is named', async () => {
    const connector = await Connector.start();
    connector.thread({ activity: 'running', run: 'run-9' }).backend.reply(Stop.route, FakeBackend.json({}));
    await expect(connector.run({ type: 'stop', threadId: Connector.thread })).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Stop.route)[0].body).toEqual({});
  });

  it('rejects a stop for a run that is no longer the active one', async () => {
    const connector = await Connector.start();
    connector.thread({ activity: 'running', run: 'run-10' });
    await expect(connector.run({ type: 'stop', threadId: Connector.thread, runId: 'run-9' })).resolves.toEqual({
      status: 'rejected',
      message: 'That run is no longer active.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });
});

describe('HostCommands models', () => {
  it('reads the catalog without a thread lookup and strips local addresses and defaults', async () => {
    const connector = await Connector.start();
    connector.backend.reply(Catalog.route, FakeBackend.json(Catalog.list));
    await expect(connector.run({ type: 'models', threadId: Connector.thread })).resolves.toEqual(Catalog.open);
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/models?thread=thread-1', headers: Connector.bearer },
    ]);
  });

  it('asks the managed endpoint with the connector key when the team policy carries provider keys', async () => {
    const connector = await Connector.start({ managed: true });
    connector.backend.reply(Catalog.managedRoute, FakeBackend.json(Catalog.list));
    const command: RemoteCommand = { type: 'models', threadId: Connector.thread };
    await expect(connector.run(command, Connector.policy)).resolves.toEqual(Catalog.keyedAndLocal);
    expect(connector.backend.requests).toEqual([
      {
        method: 'POST',
        path: '/api/internal/cloud/models',
        headers: Connector.keyed,
        body: { policy: Connector.policy, command },
      },
    ]);
  });

  it('filters the local catalog by the policy providers on a host without a connector key, keeping local providers', async () => {
    const connector = await Connector.start();
    connector.backend.reply(Catalog.route, FakeBackend.json(Catalog.list));
    await expect(connector.run({ type: 'models', threadId: Connector.thread }, Connector.policy)).resolves.toEqual(
      Catalog.keyedAndLocal,
    );
    expect(connector.backend.log).toEqual([Catalog.route]);
  });

  it('drops a provider without a team key that the computer does not report as local', async () => {
    const connector = await Connector.start({ managed: true });
    const providers = Catalog.list.providers.map((provider) =>
      provider.id === 'local' ? { id: 'local', name: 'Local', kind: 'other' as const } : provider,
    );
    connector.backend.reply(Catalog.managedRoute, FakeBackend.json({ ...Catalog.list, providers }));
    await expect(connector.run({ type: 'models', threadId: Connector.thread }, Connector.policy)).resolves.toEqual(
      Catalog.anthropicOnly,
    );
  });

  it('keeps a local model as the current one when the team has keys', async () => {
    const connector = await Connector.start({ managed: true });
    const current = { provider: 'local', id: 'llama' };
    connector.backend.reply(Catalog.managedRoute, FakeBackend.json({ ...Catalog.list, current }));
    await expect(connector.run({ type: 'models', threadId: Connector.thread }, Connector.policy)).resolves.toEqual({
      status: 'models',
      catalog: { ...Catalog.keyedAndLocal.catalog, current },
    });
  });

  it('asks the managed endpoint also without provider keys, so the computer applies the team’s local-model switch', async () => {
    const connector = await Connector.start({ managed: true });
    connector.backend.reply(Catalog.managedRoute, FakeBackend.json(Catalog.list));
    const command: RemoteCommand = { type: 'models', threadId: Connector.thread };
    const policy = { requiredSkills: [], keys: {} };
    await expect(connector.run(command, policy)).resolves.toEqual(Catalog.open);
    expect(connector.backend.requests).toEqual([
      { method: 'POST', path: '/api/internal/cloud/models', headers: Connector.keyed, body: { policy, command } },
    ]);
  });

  it('returns at most 1000 models and 1000 pinned models', async () => {
    const connector = await Connector.start();
    const models = Array.from({ length: 1001 }, (_, index) => Catalog.model('anthropic', `model-${index}`));
    const pinned = models.map(({ provider, id }) => ({ provider, id }));
    connector.backend.reply(Catalog.route, FakeBackend.json({ ...Catalog.list, models, pinned }));
    await expect(connector.run({ type: 'models', threadId: Connector.thread })).resolves.toEqual({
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

  it('hands the change to the managed endpoint when the team policy carries provider keys', async () => {
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Catalog.managedRoute, FakeBackend.json(Catalog.list));
    const command = Catalog.setModel();
    await expect(connector.run(command, Connector.policy)).resolves.toEqual(Catalog.keyedAndLocal);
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

  it('hands a change to a local model to the managed endpoint although the team has no key for it', async () => {
    const connector = await Connector.start({ managed: true });
    const current = { provider: 'local', id: 'llama' };
    connector.thread().backend.reply(Catalog.managedRoute, FakeBackend.json({ ...Catalog.list, current }));
    const command = { ...Catalog.setModel(), provider: 'local', modelId: 'llama' };
    await expect(connector.run(command, Connector.policy)).resolves.toEqual({
      status: 'models',
      catalog: { ...Catalog.keyedAndLocal.catalog, current },
    });
    expect(connector.backend.sent(Catalog.managedRoute)[0]?.body).toEqual({ policy: Connector.policy, command });
  });

  it.each([
    { name: 'running', state: { activity: 'running' as const, run: 'run-9' } },
    { name: 'waiting on a dialog', state: { activity: 'idle' as const, dialog: Connector.dialog } },
  ])('rejects a model change while the thread is $name', async ({ state }) => {
    const connector = await Connector.start();
    connector.thread(state);
    await expect(connector.run(Catalog.setModel())).resolves.toEqual({
      status: 'rejected',
      message: 'Stop the run or answer the pending request first.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });
});

describe('HostCommands branches', () => {
  it('lists the turns of the active path with their sibling position, without a thread lookup', async () => {
    const connector = await Connector.start();
    connector.backend.reply(Tree.route, FakeBackend.json(Tree.forked));
    await expect(connector.run({ type: 'branches', threadId: Connector.thread })).resolves.toEqual({
      status: 'branches',
      branches: Tree.branches,
    });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1/tree', headers: Connector.bearer },
    ]);
  });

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

  it('rejects a target that is not the end of a neighbouring branch', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Tree.route, FakeBackend.json(Tree.forked));
    await expect(connector.run(Tree.switchTo('b1-end'))).resolves.toEqual({
      status: 'rejected',
      message: 'This branch has changed. Refresh the session and try again.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute, Tree.route]);
  });

  it('rejects when the host cancels the navigation', async () => {
    const connector = await Connector.start();
    connector
      .thread()
      .backend.reply(Tree.route, FakeBackend.json(Tree.forked))
      .reply(Tree.navigateRoute, FakeBackend.json({ cancelled: true }));
    await expect(connector.run(Tree.switchTo('b3-end'))).resolves.toEqual({
      status: 'rejected',
      message: 'The host cancelled the branch switch.',
    });
  });

  it('rejects a switch while the thread is running', async () => {
    const connector = await Connector.start();
    connector.thread({ activity: 'running', run: 'run-9' });
    await expect(connector.run(Tree.switchTo('b1x-end'))).resolves.toEqual({
      status: 'rejected',
      message: 'Stop the run or answer the pending request first.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });
});

describe('HostCommands archive', () => {
  it('patches the archived flag of an idle thread', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Archive.route, FakeBackend.json({}));
    await expect(connector.run(Archive.command(true))).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      { method: 'PATCH', path: '/api/threads/thread-1', headers: Connector.posted, body: { archived: true } },
    ]);
  });

  it.each([
    { name: 'running', state: { activity: 'running' as const, run: 'run-9' } },
    { name: 'waiting on a dialog', state: { activity: 'idle' as const, dialog: Connector.dialog } },
  ])('rejects archiving a thread that is $name', async ({ state }) => {
    const connector = await Connector.start();
    connector.thread(state);
    await expect(connector.run(Archive.command(true))).resolves.toEqual({
      status: 'rejected',
      message: 'Finish the active run before archiving this session.',
    });
    expect(connector.backend.log).toEqual([Connector.threadRoute]);
  });

  it('restores a thread from the archive even while it runs', async () => {
    const connector = await Connector.start();
    connector.thread({ activity: 'running', run: 'run-9' }).backend.reply(Archive.route, FakeBackend.json({}));
    await expect(connector.run(Archive.command(false))).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Archive.route)[0].body).toEqual({ archived: false });
  });
});

describe('HostCommands replay window', () => {
  it('sends a prompt repeated under the same operation id to the backend once', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
    const command = connector.prompt();
    const first = connector.run(command);
    const second = connector.run({ ...command });
    await expect(first).resolves.toEqual({ status: 'accepted' });
    await expect(second).resolves.toEqual({ status: 'accepted' });
    await expect(connector.run({ ...command })).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.log).toEqual([Connector.threadRoute, Connector.runRoute]);
  });

  it('sends an answer repeated under the same operation id to the backend once', async () => {
    const connector = await Connector.start();
    connector.thread({ activity: 'waiting', dialog: Connector.dialog });
    connector.backend.reply(Connector.runRoute, Connector.started());
    const command = connector.answer();
    await expect(connector.run(command)).resolves.toEqual({ status: 'accepted' });
    connector.thread();
    await expect(connector.run({ ...command })).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.log).toEqual([Connector.threadRoute, Connector.runRoute]);
  });

  it('rejects an operation id reused for a different command', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
    const command = connector.prompt();
    await connector.run(command);
    await expect(connector.run({ ...command, text: 'something else' })).resolves.toEqual({
      status: 'rejected',
      message: 'This operation ID was already used for a different command.',
    });
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
  });

  it.each([
    {
      name: 'answered the thread lookup with a server error',
      failed: FakeBackend.json({}, 500),
      message: 'The host rejected the command.',
    },
    {
      name: 'answered the thread lookup with something that is not JSON',
      failed: FakeBackend.text('<html>proxy</html>'),
      message: 'The host could not perform the operation.',
    },
  ])('lets a retry under the same operation id through after the backend $name', async ({ failed, message }) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const connector = await Connector.start();
    connector.backend.reply(Connector.threadRoute, failed);
    const command = connector.prompt();
    await expect(connector.run(command)).resolves.toEqual({ status: 'rejected', message });
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
    await expect(connector.run(command)).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.log).toEqual([Connector.threadRoute, Connector.threadRoute, Connector.runRoute]);
  });

  it('lets a retry through after the backend answered the run request with a server error', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, FakeBackend.json({}, 500), Connector.started());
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

  it('forgets an operation when the replay window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, Connector.started());
    const command = connector.prompt();
    await connector.run(command);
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
    await connector.run(archive);
    await connector.run(archive);
    await connector.run({ type: 'stop', threadId: Connector.thread });
    await connector.run({ type: 'stop', threadId: Connector.thread });
    expect(connector.backend.sent(Archive.route)).toHaveLength(1);
    expect(connector.backend.sent(Stop.route)).toHaveLength(2);
  });

  it('remembers at most 1000 operations at a time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const connector = await Connector.start();
    connector.thread({ activity: 'running', run: 'run-9' });
    for (let batch = 0; batch < 20; batch++)
      await Promise.all(Array.from({ length: 50 }, () => connector.run(connector.prompt())));
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'Too many recent operations on this host.',
    });
    vi.setSystemTime(Date.now() + REMOTE_COMMAND_RETRY_WINDOW_MS);
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'This thread is already working or waiting for an answer.',
    });
  });

  it('does not remember operations it could not reach the backend for', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const connector = await Connector.start({ reachable: false });
    for (let batch = 0; batch < 20; batch++)
      await Promise.all(Array.from({ length: 50 }, () => connector.run(connector.prompt())));
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'The host could not perform the operation.',
    });
  });
});

describe('HostCommands without --control', () => {
  it.each([
    { name: 'prompt', command: (connector: Connector): RemoteCommand => connector.prompt() },
    { name: 'answer', command: (connector: Connector): RemoteCommand => connector.answer() },
    { name: 'stop', command: (): RemoteCommand => ({ type: 'stop', threadId: Connector.thread }) },
    { name: 'archive', command: (): RemoteCommand => Archive.command(true) },
    { name: 'setModel', command: (): RemoteCommand => Catalog.setModel() },
    { name: 'switchBranch', command: (): RemoteCommand => Tree.switchTo('b1x-end') },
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
    await expect(connector.run({ type: 'models', threadId: Connector.thread })).resolves.toEqual(Catalog.open);
    await expect(connector.run({ type: 'branches', threadId: Connector.thread })).resolves.toEqual({
      status: 'branches',
      branches: Tree.branches,
    });
  });
});

describe('HostCommands local engines', () => {
  const harness = { kind: 'acp', agentId: 'freehand' } as const;
  const commands = [
    { name: 'prompt', command: (connector: Connector): RemoteCommand => connector.prompt() },
    { name: 'setModel', command: (): RemoteCommand => Catalog.setModel() },
    { name: 'switchBranch', command: (): RemoteCommand => Tree.switchTo('b1x-end') },
  ];

  it.each(commands)(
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
    await expect(connector.run(Archive.command(false))).resolves.toEqual({ status: 'accepted' });
    expect(connector.backend.sent(Stop.route)).toHaveLength(1);
    expect(connector.backend.sent(Connector.runRoute)).toHaveLength(1);
    expect(connector.backend.sent(Archive.route)).toHaveLength(1);
  });

  it('keeps prompting a Pi thread and a thread from a host without harnesses', async () => {
    const connector = await Connector.start();
    connector.thread({}, { harness: { kind: 'pi' } }).backend.reply(Connector.runRoute, Connector.started());
    await expect(connector.run(connector.prompt())).resolves.toEqual({ status: 'accepted' });
    connector.thread();
    await expect(connector.run(connector.prompt())).resolves.toEqual({ status: 'accepted' });
  });
});

describe('HostCommands backend failures', () => {
  it.each([
    { status: 404, managed: false, message: 'The thread no longer exists on this host.' },
    { status: 404, managed: true, message: 'The thread no longer exists on this host.' },
    { status: 403, managed: false, message: 'The host rejected the command.' },
    { status: 403, managed: true, message: 'The host rejected the command.' },
    { status: 401, managed: true, message: 'The host rejected the command.' },
    { status: 500, managed: false, message: 'The host rejected the command.' },
  ])('maps a $status from the backend (enrolled: $managed) to "$message"', async ({ status, managed, message }) => {
    const connector = await Connector.start({ managed });
    connector.backend.reply(Connector.threadRoute, FakeBackend.json({ message: 'backend detail' }, status));
    await expect(connector.run(connector.prompt())).resolves.toEqual({ status: 'rejected', message });
  });

  it('names the team policy when the backend of an enrolled computer refuses the run policy', async () => {
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Connector.runRoute, FakeBackend.json(Connector.policyRefusal, 403));
    await expect(connector.run(connector.prompt(), Connector.policy)).resolves.toEqual({
      status: 'rejected',
      message: 'Managed team policy has not been enabled on the host.',
      code: 'host.run-policy-refused',
    });
  });

  it('does not read a refused run policy from the sentence of a 403 that has no code', async () => {
    const connector = await Connector.start({ managed: true });
    const { statusCode, message, error } = Connector.policyRefusal;
    connector.thread().backend.reply(Connector.runRoute, FakeBackend.json({ statusCode, message, error }, 403));
    await expect(connector.run(connector.prompt(), Connector.policy)).resolves.toEqual({
      status: 'rejected',
      message: 'The host rejected the command.',
    });
  });

  it('names the team policy by the code of the 403, however its sentence is worded', async () => {
    const connector = await Connector.start({ managed: true });
    const { code } = Connector.policyRefusal;
    connector
      .thread()
      .backend.reply(Connector.runRoute, FakeBackend.json({ statusCode: 403, message: 'Reworded.', code }, 403));
    await expect(connector.run(connector.prompt(), Connector.policy)).resolves.toEqual({
      status: 'rejected',
      message: 'Managed team policy has not been enabled on the host.',
      code,
    });
  });

  it('answers a 403 with a code it does not know with the general sentence and no code', async () => {
    const connector = await Connector.start({ managed: true });
    connector
      .thread()
      .backend.reply(Connector.runRoute, FakeBackend.json({ message: 'backend detail', code: 'host.later' }, 403));
    const result = await connector.run(connector.prompt(), Connector.policy);
    expect(result).toEqual({ status: 'rejected', message: 'The host rejected the command.' });
    expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty('code');
  });

  it('answers a 403 without a readable body with the general sentence', async () => {
    const connector = await Connector.start({ managed: true });
    connector.thread().backend.reply(Connector.runRoute, FakeBackend.text('Forbidden', 403));
    await expect(connector.run(connector.prompt(), Connector.policy)).resolves.toEqual({
      status: 'rejected',
      message: 'The host rejected the command.',
    });
  });

  it('maps an error status of a later request the same way', async () => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.runRoute, FakeBackend.json({ message: 'backend detail' }, 500));
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'The host rejected the command.',
    });
  });

  it.each([
    { name: 'prompt', command: (connector: Connector): RemoteCommand => connector.prompt() },
    { name: 'transcript', command: (): RemoteCommand => ({ type: 'transcript', threadId: Connector.thread }) },
    { name: 'models', command: (): RemoteCommand => ({ type: 'models', threadId: Connector.thread }) },
    { name: 'branches', command: (): RemoteCommand => ({ type: 'branches', threadId: Connector.thread }) },
  ])(
    'rejects $name with its own sentence and logs the fetch error when the backend is unreachable',
    async ({ command }) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const connector = await Connector.start({ reachable: false });
      await expect(connector.run(command(connector))).resolves.toEqual({
        status: 'rejected',
        message: 'The host could not perform the operation.',
      });
      expect(logged.mock.calls).toEqual([[expect.stringMatching(/^\[remote-connector\] command: fetch failed/)]]);
    },
  );

  it('hides schema details when the backend answers with an unexpected shape', async () => {
    const connector = await Connector.start();
    connector.backend.reply(Connector.threadRoute, FakeBackend.json({ state: { activity: 'sleeping' } }));
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'The host could not perform the operation.',
    });
  });

  it('answers with its own sentence and logs the parser error when the backend answers with something that is not JSON', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const connector = await Connector.start();
    connector.backend.reply(Connector.threadRoute, FakeBackend.text('<html>proxy</html>'));
    await expect(connector.run(connector.prompt())).resolves.toEqual({
      status: 'rejected',
      message: 'The host could not perform the operation.',
    });
    expect(logged.mock.calls).toEqual([['[remote-connector] command: invalid JSON']]);
  });
});
