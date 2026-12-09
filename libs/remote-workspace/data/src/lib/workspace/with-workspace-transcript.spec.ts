import { REMOTE_CHAT_MESSAGE_CHARS, REMOTE_TRANSCRIPT_MESSAGES, type RemoteBranches } from '@pi-kit/remote-protocol';
import { WorkspaceBackend } from './workspace-backend.testing';
import { WorkspacePolicy } from './workspace-state';

describe('withWorkspaceTranscript', () => {
  const { host, polled, desktop, transcript, message } = WorkspaceBackend;
  const unreadable = { key: 'cloud.workspace.problems.unreadable' };
  let backend: WorkspaceBackend;

  beforeEach(() => {
    backend = new WorkspaceBackend();
  });

  afterEach(() => backend.dispose());

  it('applies snapshot, message, text and run frames', async () => {
    await backend.follow();
    const chat = await backend.open('thread-1');
    expect(backend.store.thread()).toBe('thread-1');
    expect(backend.store.transcript()).toBeNull();
    expect(backend.requests).toEqual([`GET ${host}/overview`, `GET ${host}/chat/thread-1`]);

    chat.send({ type: 'snapshot', transcript: transcript({ messages: [message('m1', 'Hi', 'user')] }) });
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toEqual(transcript({ messages: [message('m1', 'Hi', 'user')] }));

    chat.send(
      { type: 'message', message: message('m2', '') },
      { type: 'text', id: 'm2', delta: 'Hel' },
      { type: 'text', id: 'm2', delta: 'lo' },
      { type: 'text', id: 'missing', delta: 'lost' },
      { type: 'run', running: true, runId: 'run-1' },
    );
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toEqual(
      transcript({ messages: [message('m1', 'Hi', 'user'), message('m2', 'Hello')], running: true, runId: 'run-1' }),
    );

    chat.send(
      { type: 'message', message: message('m2', '') },
      { type: 'message', message: message('m1', 'Hey', 'user') },
    );
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()?.messages).toEqual([message('m1', 'Hey', 'user'), message('m2', 'Hello')]);
    expect(backend.store.transcriptError()).toBeNull();
    expect(backend.commands).toEqual([]);
  });

  it('waits for a snapshot before it applies updates', async () => {
    await backend.follow();
    const chat = await backend.open('thread-1');
    chat.send({ type: 'message', message: message('m1', 'Hi') }, { type: 'run', running: true });
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toBeNull();
  });

  it('keeps the newest messages and characters the protocol allows', async () => {
    await backend.follow();
    const chat = await backend.open('thread-1');
    const messages = Array.from({ length: REMOTE_TRANSCRIPT_MESSAGES }, (_, index) => message(`m${index}`, 'text'));
    messages[1] = message('m1', 'a'.repeat(REMOTE_CHAT_MESSAGE_CHARS));

    chat.send(
      { type: 'snapshot', transcript: transcript({ messages }) },
      { type: 'message', message: message('newest', 'last') },
      { type: 'text', id: 'm1', delta: 'bc' },
    );
    await WorkspaceBackend.settle();

    const shown = backend.store.transcript()?.messages ?? [];
    expect(shown).toHaveLength(REMOTE_TRANSCRIPT_MESSAGES);
    expect(shown[0].id).toBe('m1');
    expect(shown[0].text).toHaveLength(REMOTE_CHAT_MESSAGE_CHARS);
    expect(shown[0].text.endsWith('abc')).toBe(true);
    expect(shown.at(-1)).toEqual(message('newest', 'last'));
  });

  it('loads the branches of an idle desktop chat', async () => {
    const branches: RemoteBranches = [{ id: 'entry-1', turn: 1, index: 0, count: 2, next: 'entry-2' }];
    backend.reply('branches', () => ({ status: 'branches', branches }));
    await backend.follow(desktop);
    const chat = await backend.open('thread-1');

    chat.send({ type: 'snapshot', transcript: transcript({ running: true }) });
    await WorkspaceBackend.settle();
    expect(backend.sent('branches')).toHaveLength(0);

    chat.send({ type: 'snapshot', transcript: transcript() });
    await WorkspaceBackend.settle();
    expect(backend.sent('branches')).toEqual([{ type: 'branches', threadId: 'thread-1' }]);
    expect(backend.store.branches()).toEqual(branches);
  });

  it('polls the transcript when the host cannot stream chat', async () => {
    let shown = transcript({ messages: [message('m1', 'Hi')] });
    backend.reply('transcript', () => ({ status: 'transcript', transcript: shown }));
    await backend.follow(polled);
    backend.store.selectThread('thread-1');
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toEqual(shown);
    expect(backend.commands).toEqual([{ type: 'transcript', threadId: 'thread-1' }]);

    shown = transcript({ messages: [message('m1', 'Hi'), message('m2', 'Hello')] });
    await WorkspaceBackend.advance(WorkspacePolicy.transcriptPollMs - 1);
    expect(backend.commands).toHaveLength(1);
    await WorkspaceBackend.advance(1);
    expect(backend.commands).toHaveLength(2);
    expect(backend.store.transcript()).toEqual(shown);
    expect(backend.requests.filter((request) => request.includes('/chat/'))).toEqual([]);
  });

  it('shows why a poll failed and keeps polling', async () => {
    backend.reply('transcript', () => ({ status: 'rejected', message: 'Session not found.' }));
    await backend.follow(polled);
    backend.store.selectThread('thread-1');
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toBeNull();
    expect(backend.store.transcriptError()).toEqual({ text: 'Session not found.' });

    backend.reply('transcript', () => 502);
    await WorkspaceBackend.advance(WorkspacePolicy.transcriptPollMs);
    expect(backend.store.transcriptError()).toEqual({ key: 'cloud.workspace.problems.hostUnreachable' });

    backend.reply('transcript', () => new Error('offline'));
    await WorkspaceBackend.advance(WorkspacePolicy.transcriptPollMs);
    expect(backend.store.transcriptError()).toEqual({ key: 'cloud.workspace.problems.transcript' });

    backend.reply('transcript', () => ({ status: 'transcript', transcript: transcript() }));
    await WorkspaceBackend.advance(WorkspacePolicy.transcriptPollMs);
    expect(backend.store.transcript()).toEqual(transcript());
    expect(backend.store.transcriptError()).toBeNull();
  });

  it('polls once when the chat stream ends, then streams again', async () => {
    await backend.follow();
    const first = await backend.open('thread-1');
    const second = backend.chatStream();
    backend.reply('transcript', () => ({ status: 'transcript', transcript: transcript({ runProblem: 'polled' }) }));

    first.drop();
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toEqual(transcript({ runProblem: 'polled' }));

    await WorkspaceBackend.advance(WorkspacePolicy.transcriptPollMs);
    second.send({ type: 'snapshot', transcript: transcript({ runProblem: 'streamed' }) });
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toEqual(transcript({ runProblem: 'streamed' }));
    expect(backend.commands).toHaveLength(1);
  });

  it.each([
    ['a frame of another shape', `${JSON.stringify({ type: 'unknown' })}\n`],
    ['a frame that is not JSON', 'snapshot\n'],
  ])('shows an unreadable transcript on %s and stops that thread', async (_name, frame) => {
    await backend.follow();
    const chat = await backend.open('thread-1');
    chat.send({ type: 'snapshot', transcript: transcript({ messages: [message('m1', 'Hi')] }) });
    chat.write(frame);
    await WorkspaceBackend.settle();

    expect(backend.store.transcriptError()).toEqual(unreadable);
    expect(backend.store.transcript()?.messages).toEqual([message('m1', 'Hi')]);
    expect(backend.store.thread()).toBe('thread-1');
    expect(backend.store.error()).toBeNull();

    const requests = backend.requests.length;
    await WorkspaceBackend.advance(10 * WorkspacePolicy.transcriptPollMs);
    expect(backend.requests).toHaveLength(requests);
    expect(backend.commands).toEqual([]);

    const next = await backend.open('thread-2');
    next.send({ type: 'snapshot', transcript: transcript() });
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toEqual(transcript());
    expect(backend.store.transcriptError()).toBeNull();
  });

  it('hands an expired session to its caller', async () => {
    await backend.follow();
    backend.chatStatus(401);
    backend.store.selectThread('thread-1');
    await WorkspaceBackend.advance(10 * WorkspacePolicy.transcriptPollMs);

    expect(backend.expired).toHaveBeenCalledTimes(1);
    expect(backend.commands).toEqual([]);
  });

  it('leaves the host when the thread stream reports changed access', async () => {
    await backend.follow();
    backend.chatStatus(403);
    backend.store.selectThread('thread-1');
    await WorkspaceBackend.advance(10 * WorkspacePolicy.transcriptPollMs);

    expect(backend.store.thread()).toBe('');
    expect(backend.store.overview()).toBeNull();
    expect(backend.store.error()).toEqual({ key: 'cloud.workspace.problems.accessChanged' });
    expect(backend.requests).toHaveLength(2);
  });

  it('follows one thread at a time', async () => {
    await backend.follow();
    const first = await backend.open('thread-1');
    first.send({ type: 'snapshot', transcript: transcript({ messages: [message('m1', 'Hi')] }) });
    await WorkspaceBackend.settle();

    const second = await backend.open('thread-2');
    expect(backend.store.thread()).toBe('thread-2');
    expect(backend.store.transcript()).toBeNull();

    first.send({ type: 'run', running: true });
    second.send({ type: 'snapshot', transcript: transcript() });
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()).toEqual(transcript());

    backend.store.selectThread('thread-2');
    backend.store.selectThread('');
    await WorkspaceBackend.settle();
    expect(backend.store.thread()).toBe('');
    expect(backend.requests.filter((request) => request.includes('/chat/'))).toHaveLength(2);
  });

  it('holds a session shown elsewhere without asking the computer, and follows it once asked', async () => {
    await backend.follow(desktop);
    backend.store.selectThread('thread-1', false);
    await WorkspaceBackend.settle();
    expect(backend.store.thread()).toBe('thread-1');
    expect(backend.requests).toEqual([`GET ${host}/overview`]);
    expect(backend.commands).toEqual([]);

    backend.store.selectThread('thread-1', false);
    const chat = await backend.open('thread-1');
    chat.send({ type: 'snapshot', transcript: transcript({ messages: [message('m1', 'Hi')] }) });
    await WorkspaceBackend.settle();
    expect(backend.store.transcript()?.messages).toEqual([message('m1', 'Hi')]);

    backend.store.selectThread('thread-1', false);
    await WorkspaceBackend.settle();
    expect(backend.store.thread()).toBe('thread-1');
    expect(backend.store.transcript()).toBeNull();
    expect(backend.requests.filter((request) => request.includes('/chat/'))).toHaveLength(1);
  });

  it('selects no thread without a followed host', async () => {
    backend.store.selectThread('thread-1');
    await WorkspaceBackend.settle();
    expect(backend.store.thread()).toBe('');
    expect(backend.requests).toEqual([]);
  });
});
