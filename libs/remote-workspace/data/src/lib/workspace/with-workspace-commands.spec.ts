import { CloudProblem } from '@pi-kit/remote-cloud-http';
import {
  REMOTE_COMMAND_RETRY_WINDOW_MS,
  type RemoteBranches,
  type RemoteCommandResult,
  type RemoteOverview,
  type RemoteThread,
} from '@pi-kit/remote-protocol';
import { WorkspaceBackend } from './workspace-backend.testing';

describe('withWorkspaceCommands', () => {
  const { desktop, online, transcript, image, catalog, model } = WorkspaceBackend;
  const unknown: RemoteCommandResult = { status: 'rejected', message: 'No answer yet.', delivery: 'unknown' };
  const branches: RemoteBranches = [{ id: 'entry-2', turn: 2, index: 0, count: 2, previous: 'entry-1' }];
  let backend: WorkspaceBackend;

  beforeEach(() => {
    backend = new WorkspaceBackend();
  });

  afterEach(() => backend.dispose());

  const prompt = async (text: string): Promise<string> => {
    backend.store.updateDraft(text);
    await backend.store.sendPrompt();
    return backend.sent('prompt').at(-1)?.operationId ?? '';
  };

  it('sends the draft with its images and clears it once accepted', async () => {
    await backend.follow();
    await backend.open('thread-1');
    backend.store.updateDraft('  hello  ');
    backend.store.addImages([image('a')]);

    await backend.store.sendPrompt();
    expect(backend.sent('prompt')).toEqual([
      {
        type: 'prompt',
        threadId: 'thread-1',
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        text: 'hello',
        images: [{ mimeType: 'image/png', data: 'AAAA' }],
      },
    ]);
    expect(backend.inits.at(-1)).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error' });
    expect(backend.store.draft()).toBe('');
    expect(backend.store.images()).toEqual([]);
    expect(backend.store.commandPending()).toBe(false);
    expect(backend.store.commandError()).toBeNull();

    await backend.store.sendPrompt();
    expect(backend.sent('prompt')).toHaveLength(1);
  });

  it('sends one command at a time and keeps a draft that changed meanwhile', async () => {
    let finish: (result: RemoteCommandResult) => void = () => undefined;
    backend.reply(
      'prompt',
      () =>
        new Promise<RemoteCommandResult>((resolve) => {
          finish = resolve;
        }),
    );
    await backend.follow();
    await backend.open('thread-1');
    backend.store.updateDraft('hello');

    const sending = backend.store.sendPrompt();
    expect(backend.store.commandPending()).toBe(true);
    await backend.store.sendPrompt();
    backend.store.updateDraft('hello again');
    finish({ status: 'accepted' });
    await sending;

    expect(backend.sent('prompt')).toHaveLength(1);
    expect(backend.store.commandPending()).toBe(false);
    expect(backend.store.draft()).toBe('hello again');
  });

  it('resends with the same operation while delivery is unknown, and with a new one once settled', async () => {
    await backend.follow();
    await backend.open('thread-1');

    backend.reply('prompt', () => unknown);
    const first = await prompt('hello');
    expect(backend.store.commandError()).toEqual({ text: 'No answer yet.' });
    expect(backend.store.draft()).toBe('hello');
    backend.reply('prompt', () => new Error('offline'));
    expect(await prompt('hello')).toBe(first);
    expect(backend.store.commandError()).toEqual({ key: 'cloud.workspace.problems.command' });
    backend.reply('prompt', () => 502);
    expect(await prompt('hello')).toBe(first);
    expect(backend.store.commandError()).toEqual({ key: 'cloud.workspace.problems.hostUnreachable' });

    backend.reply('prompt', () => ({ status: 'accepted' }));
    expect(await prompt('hello')).toBe(first);
    expect(backend.store.commandError()).toBeNull();
    expect(backend.store.draft()).toBe('');
    expect(await prompt('hello')).not.toBe(first);
  });

  it('starts a new operation for another prompt, a refusal or an expired retry window', async () => {
    await backend.follow();
    await backend.open('thread-1');

    backend.reply('prompt', () => unknown);
    const first = await prompt('hello');
    const second = await prompt('hello there');
    expect(second).not.toBe(first);
    expect(await prompt('hello there')).toBe(second);

    vi.setSystemTime(Date.now() + REMOTE_COMMAND_RETRY_WINDOW_MS);
    const third = await prompt('hello there');
    expect(third).not.toBe(second);

    backend.reply('prompt', () => ({ status: 'rejected', message: 'Not now.' }));
    expect(await prompt('hello there')).toBe(third);
    expect(backend.store.commandError()).toEqual({ text: 'Not now.' });
    backend.reply('prompt', () => 400);
    const fourth = await prompt('hello there');
    expect(fourth).not.toBe(third);
    backend.reply('prompt', () => unknown);
    const fifth = await prompt('hello there');
    expect(fifth).not.toBe(fourth);

    await backend.open('thread-2');
    expect(await prompt('hello there')).not.toBe(fifth);
  });

  it('forgets operations on reset', async () => {
    backend.reply('prompt', () => unknown);
    await backend.follow();
    await backend.open('thread-1');
    const first = await prompt('hello');

    backend.store.reset();
    await backend.follow();
    await backend.open('thread-1');
    expect(await prompt('hello')).not.toBe(first);
  });

  it.each([
    ['is offline', { state: 'offline' } as const],
    ['may not be controlled', { ...online, canControl: false }],
  ])('sends nothing while the host %s', async (_name, overview) => {
    await backend.follow(overview);
    await backend.open('thread-1');
    expect(await prompt('hello')).toBe('');
    expect(await backend.store.chooseModel(model)).toBe(false);
    expect(backend.store.draft()).toBe('hello');
    expect(backend.store.commandPending()).toBe(false);
  });

  it('keeps a local engine thread to stop, approvals and archive, and follows a same-ID engine change', async () => {
    const listed: RemoteThread = { id: 'thread-1', title: 'Local', activity: 'idle' };
    const host = (thread: RemoteThread): RemoteOverview => ({
      state: 'online',
      threads: [thread],
      canStreamChat: true,
      canUseDesktopChat: true,
    });
    const hosts = await backend.follow(host({ ...listed, localEngine: 'acp' }));
    const chat = await backend.open('thread-1');
    chat.send({ type: 'snapshot', transcript: transcript() });
    await WorkspaceBackend.settle();
    expect(backend.store.localEngine()).toBe('acp');
    expect(await prompt('hello')).toBe('');
    expect(await backend.store.chooseModel(model)).toBe(false);
    await backend.store.switchBranch('entry-1');
    expect(backend.store.draft()).toBe('hello');

    chat.send({
      type: 'snapshot',
      transcript: transcript({
        running: true,
        runId: 'run-1',
        interrupt: { id: 'dialog-1', method: 'confirm', question: 'Allow?', options: [] },
      }),
    });
    await WorkspaceBackend.settle();
    await backend.store.answer({ confirmed: true });
    await backend.store.stop();
    await backend.store.archiveSession('thread-1', false);
    expect(backend.commands.map(({ type }) => type)).toEqual(['answer', 'stop', 'archive']);

    hosts.send(host(listed));
    await WorkspaceBackend.settle();
    expect(backend.store.localEngine()).toBeUndefined();
    chat.send({ type: 'snapshot', transcript: transcript() });
    await WorkspaceBackend.settle();
    expect(await prompt('hello')).not.toBe('');
  });

  it('hands an expired session to its caller', async () => {
    backend.reply('prompt', () => 401);
    await backend.follow();
    await backend.open('thread-1');
    await prompt('hello');

    expect(backend.expired).toHaveBeenCalledTimes(1);
    expect(backend.store.commandError()).toBeNull();
    expect(backend.store.commandPending()).toBe(false);
  });

  it('stops the run and answers the dialog of the open thread', async () => {
    await backend.follow();
    const chat = await backend.open('thread-1');
    await backend.store.answer({ confirmed: true });
    expect(backend.commands).toEqual([]);

    chat.send({
      type: 'snapshot',
      transcript: transcript({
        running: true,
        runId: 'run-1',
        interrupt: { id: 'dialog-1', method: 'confirm', question: 'Continue?', options: [] },
      }),
    });
    await WorkspaceBackend.settle();
    await backend.store.stop();
    await backend.store.answer({ confirmed: true });

    expect(backend.commands).toEqual([
      { type: 'stop', threadId: 'thread-1', runId: 'run-1' },
      {
        type: 'answer',
        threadId: 'thread-1',
        operationId: expect.any(String),
        interruptId: 'dialog-1',
        answer: { confirmed: true },
      },
    ]);
  });

  it('branches the prompt and leaves the branch draft once the branch is switched', async () => {
    backend.reply('branches', () => ({ status: 'branches', branches }));
    await backend.follow(desktop);
    const chat = await backend.open('thread-1');
    chat.send({ type: 'snapshot', transcript: transcript() });
    await WorkspaceBackend.settle();

    backend.store.beginBranch('entry-2', 'again');
    backend.reply('switchBranch', () => ({ status: 'rejected', message: 'Busy.' }));
    await backend.store.switchBranch('entry-1');
    expect(backend.store.branchDraft()).toEqual({ id: 'entry-2', turn: 2 });
    expect(backend.store.commandError()).toEqual({ text: 'Busy.' });

    backend.reply('switchBranch', () => ({ status: 'accepted' }));
    await backend.store.switchBranch('entry-1');
    expect(backend.sent('switchBranch').at(-1)).toMatchObject({ threadId: 'thread-1', target: 'entry-1' });
    expect(backend.store.branchDraft()).toBeNull();

    backend.store.beginBranch('entry-2', 'again');
    await backend.store.sendPrompt();
    expect(backend.sent('prompt').at(-1)).toMatchObject({ text: 'again', branchFrom: 'entry-2' });
    expect(backend.store.branchDraft()).toBeNull();
    expect(backend.store.draft()).toBe('');
  });

  it('archives a session and closes it when it is the open thread', async () => {
    await backend.follow();
    await backend.open('thread-1');

    await backend.store.archiveSession('thread-2', true);
    expect(backend.store.thread()).toBe('thread-1');
    await backend.store.archiveSession('thread-1', false);
    expect(backend.store.thread()).toBe('thread-1');
    await backend.store.archiveSession('thread-1', true);
    expect(backend.store.thread()).toBe('');
    expect(backend.sent('archive')).toMatchObject([
      { threadId: 'thread-2', archived: true },
      { threadId: 'thread-1', archived: false },
      { threadId: 'thread-1', archived: true },
    ]);
  });

  it('rejects an archive the host did not confirm with a CloudProblem', async () => {
    const problem = async (): Promise<unknown> =>
      backend.store.archiveSession('thread-1', true).catch((error: unknown) => error);
    expect(await problem()).toEqual(new CloudProblem({ key: 'cloud.workspace.problems.hostUnavailable' }));
    expect(backend.commands).toEqual([]);

    await backend.follow();
    backend.reply('archive', () => ({ status: 'rejected', message: 'Session is running.' }));
    const rejected = await problem();
    expect(rejected).toBeInstanceOf(CloudProblem);
    expect(CloudProblem.of(rejected, 'fallback')).toEqual({ text: 'Session is running.' });

    backend.reply('archive', () => ({ status: 'transcript', transcript: transcript() }));
    expect(CloudProblem.of(await problem(), 'fallback')).toEqual({ key: 'cloud.workspace.problems.hostUnconfirmed' });

    backend.reply('archive', () => 502);
    expect(CloudProblem.of(await problem(), 'fallback')).toEqual({ key: 'cloud.workspace.problems.hostUnreachable' });
  });

  it('loads the model catalog of a desktop chat and reloads it on request', async () => {
    await backend.follow();
    await backend.open('thread-1');
    expect(backend.store.catalog()).toBeNull();
    expect(backend.sent('models')).toHaveLength(0);

    await backend.follow(desktop, 'host-2');
    await backend.open('thread-1');
    expect(backend.sent('models')).toEqual([{ type: 'models', threadId: 'thread-1' }]);
    expect(backend.store.catalog()).toEqual(catalog());
    expect(backend.store.modelsError()).toBeNull();

    backend.reply('models', () => ({ status: 'models', catalog: catalog([]) }));
    await backend.store.loadModels();
    expect(backend.store.catalog()).toEqual(catalog([]));
    expect(backend.store.modelsError()).toEqual({ key: 'cloud.workspace.models.none' });

    backend.reply('models', () => ({ status: 'rejected', message: 'Sign in on the computer.' }));
    await backend.store.loadModels();
    expect(backend.store.modelsError()).toEqual({ text: 'Sign in on the computer.' });

    backend.reply('models', () => 502);
    await backend.store.loadModels();
    expect(backend.store.modelsError()).toEqual({ key: 'cloud.workspace.models.unavailable' });

    backend.reply('models', () => ({ status: 'models', catalog: catalog() }));
    await backend.store.loadModels();
    expect(backend.store.modelsError()).toBeNull();
  });

  it('chooses a model and shows the catalog the host answers with', async () => {
    const chosen = { ...catalog(), current: { provider: model.provider, id: model.id } };
    backend.reply('setModel', () => ({ status: 'models', catalog: chosen }));
    expect(await backend.store.chooseModel(model)).toBe(false);

    await backend.follow(desktop);
    await backend.open('thread-1');
    expect(await backend.store.chooseModel(model)).toBe(true);
    expect(backend.sent('setModel')).toMatchObject([
      { threadId: 'thread-1', provider: 'anthropic', modelId: 'claude' },
    ]);
    expect(backend.store.catalog()).toEqual(chosen);

    backend.reply('setModel', () => ({ status: 'rejected', message: 'Unknown model.' }));
    expect(await backend.store.chooseModel(model)).toBe(false);
    expect(backend.store.commandError()).toEqual({ text: 'Unknown model.' });
    expect(backend.store.catalog()).toEqual(chosen);
  });
});
