import type { RemoteChatUpdate } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { Connector } from './testing/connector';
import { FakeBackend, HeldStream } from './testing/fake-backend';
import { Tree } from './testing/tree';

class Chat {
  static readonly eventsRoute = 'GET /api/threads/events';
  static readonly hello = { id: 'u1', role: 'user', content: 'hello' };
  static readonly bashCall = {
    id: 'a1',
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 't1', type: 'function', function: { name: 'bash', arguments: '{}' } }],
  };
  static readonly bigImage = 'A'.repeat(800_000);

  readonly frames: RemoteChatUpdate[] = [];
  private readonly stop = new AbortController();

  constructor(private readonly connector: Connector) {}

  static image(value: string): Record<string, unknown> {
    return { type: 'image', source: { type: 'data', mimeType: 'image/png', value } };
  }

  follow(until: (frames: RemoteChatUpdate[]) => boolean, desktopChat = false): Promise<void> {
    return this.connector.chat.follow(Connector.thread, this.stop.signal, desktopChat, (frame) => {
      this.frames.push(frame);
      if (until(this.frames)) this.stop.abort();
    });
  }
}

describe('HostCommands followChat', () => {
  it('sends a snapshot with tool rows, waits on the thread events and sends the next snapshot only when it differs', async () => {
    const connector = await Connector.start({ managed: true });
    const first = [
      Chat.hello,
      Chat.bashCall,
      { id: 'r1', role: 'tool', toolCallId: 't1', content: 'ok' },
      { id: 'a2', role: 'assistant', content: 'z'.repeat(9000) },
    ];
    connector
      .thread()
      .backend.reply(
        Connector.connectRoute,
        FakeBackend.events(Connector.hydrate({ messages: first })),
        FakeBackend.events(Connector.hydrate({ messages: first })),
        FakeBackend.events(Connector.hydrate({ messages: [...first, { id: 'u2', role: 'user', content: 'more' }] })),
      )
      .reply(
        Chat.eventsRoute,
        FakeBackend.lines({ type: 'ping' }, { type: 'gone', id: 'another-thread' }, { type: 'gone', id: 'thread-1' }),
        FakeBackend.lines({ type: 'snapshot', states: {} }),
      );
    const chat = new Chat(connector);
    await chat.follow((frames) => frames.length === 2);
    const messages = [
      { id: 'u1', role: 'user', text: 'hello' },
      { id: 'tool:t1', role: 'tool', text: 'bash', active: false },
      { id: 'a2', role: 'assistant', text: 'z'.repeat(8000) },
    ];
    expect(chat.frames).toEqual([
      { type: 'snapshot', transcript: { messages, interrupt: null, running: false } },
      {
        type: 'snapshot',
        transcript: {
          messages: [...messages, { id: 'u2', role: 'user', text: 'more' }],
          interrupt: null,
          running: false,
        },
      },
    ]);
    expect(connector.backend.requests.slice(0, 3)).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/connect',
        headers: Connector.hydrated,
        body: Connector.input(expect.stringMatching(/^[0-9a-f-]{36}$/)),
      },
      { method: 'GET', path: '/api/threads/events', headers: Connector.bearer },
    ]);
    expect(connector.backend.log).toEqual([
      Connector.threadRoute,
      Connector.connectRoute,
      Chat.eventsRoute,
      Connector.threadRoute,
      Connector.connectRoute,
      Chat.eventsRoute,
      Connector.threadRoute,
      Connector.connectRoute,
    ]);
  });

  it('translates the events of a running thread into message, text and run frames', async () => {
    const connector = await Connector.start();
    connector
      .thread({ activity: 'running', run: 'run-9' })
      .backend.reply(
        Connector.connectRoute,
        FakeBackend.events(
          { type: 'TEXT_MESSAGE_START', messageId: 'before-hydration', role: 'assistant' },
          Connector.hydrate({ messages: [Chat.hello, Chat.bashCall], running: true }),
          { type: 'TEXT_MESSAGE_START', messageId: 'a3' },
          { type: 'TEXT_MESSAGE_START', messageId: 'd1', role: 'developer' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a3', delta: 'd'.repeat(9000) },
          { type: 'TOOL_CALL_START', toolCallId: 't2', toolCallName: 'n'.repeat(150) },
          { type: 'TOOL_CALL_RESULT', toolCallId: 't2' },
          { type: 'TOOL_CALL_RESULT', toolCallId: 't1' },
          { type: 'TOOL_CALL_RESULT', toolCallId: 'unknown' },
          { type: 'MESSAGES_SNAPSHOT', messages: [Chat.hello] },
          { type: 'RUN_FINISHED' },
        ),
      );
    const chat = new Chat(connector);
    await chat.follow((frames) => frames.at(-1)?.type === 'run');
    expect(chat.frames).toEqual([
      {
        type: 'snapshot',
        transcript: {
          messages: [
            { id: 'u1', role: 'user', text: 'hello' },
            { id: 'a1', role: 'assistant', text: '' },
            { id: 'tool:t1', role: 'tool', text: 'bash', active: true },
          ],
          interrupt: null,
          running: true,
          runId: 'run-9',
        },
      },
      { type: 'message', message: { id: 'a3', role: 'assistant', text: '' } },
      { type: 'text', id: 'a3', delta: 'd'.repeat(4000) },
      { type: 'text', id: 'a3', delta: 'd'.repeat(4000) },
      { type: 'text', id: 'a3', delta: 'd'.repeat(1000) },
      { type: 'message', message: { id: 'tool:t2', role: 'tool', text: 'n'.repeat(100), active: true } },
      { type: 'message', message: { id: 'tool:t2', role: 'tool', text: 'n'.repeat(100), active: false } },
      { type: 'message', message: { id: 'tool:t1', role: 'tool', text: 'bash', active: false } },
      {
        type: 'snapshot',
        transcript: {
          messages: [{ id: 'u1', role: 'user', text: 'hello' }],
          interrupt: null,
          running: true,
          runId: 'run-9',
        },
      },
      { type: 'run', running: false },
    ]);
    expect(connector.backend.log).toEqual([Connector.threadRoute, Connector.connectRoute]);
  });

  it('adds the images of user messages for a desktop chat, newest first within the attachment budget', async () => {
    const connector = await Connector.start();
    connector.thread().transcript({
      messages: [
        { id: 'u0', role: 'user', content: [Chat.image(Chat.bigImage)] },
        {
          id: 'u1',
          role: 'user',
          content: [{ type: 'text', text: 'see' }, ...Array.from({ length: 9 }, () => Chat.image('AAAA'))],
        },
        { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'ok' }, Chat.image('AAAA')] },
        { id: 'u2', role: 'user', content: [Chat.image(Chat.bigImage)] },
      ],
    });
    const chat = new Chat(connector);
    await chat.follow(() => true, true);
    expect(chat.frames).toEqual([
      {
        type: 'snapshot',
        transcript: {
          messages: [
            {
              id: 'u1',
              role: 'user',
              text: 'see',
              images: Array.from({ length: 8 }, () => ({ mimeType: 'image/png', data: 'AAAA' })),
            },
            { id: 'a1', role: 'assistant', text: 'ok' },
            { id: 'u2', role: 'user', text: '', images: [{ mimeType: 'image/png', data: Chat.bigImage }] },
          ],
          interrupt: null,
          running: false,
        },
      },
    ]);
  });

  it('leaves images out when the follower is not a desktop chat', async () => {
    const connector = await Connector.start();
    connector.thread().transcript({
      messages: [
        { id: 'u1', role: 'user', content: [{ type: 'text', text: 'see' }, Chat.image('AAAA')] },
        { id: 'u2', role: 'user', content: [Chat.image('AAAA')] },
      ],
    });
    const chat = new Chat(connector);
    await chat.follow(() => true);
    expect(chat.frames).toEqual([
      {
        type: 'snapshot',
        transcript: { messages: [{ id: 'u1', role: 'user', text: 'see' }], interrupt: null, running: false },
      },
    ]);
  });

  it('follows again when a branch switch through the connector is accepted', async () => {
    const connector = await Connector.start();
    const held = new HeldStream();
    connector
      .thread()
      .backend.reply(
        Connector.connectRoute,
        FakeBackend.events(Connector.hydrate({ messages: [Chat.hello] })),
        FakeBackend.events(Connector.hydrate({ messages: [{ id: 'u9', role: 'user', content: 'other branch' }] })),
      )
      .reply(Chat.eventsRoute, held.reply)
      .reply(Tree.route, FakeBackend.json(Tree.forked))
      .reply(Tree.navigateRoute, FakeBackend.json({ cancelled: false }));
    const chat = new Chat(connector);
    const following = chat.follow((frames) => frames.length === 2);
    await connector.backend.received(Chat.eventsRoute);
    await expect(connector.run(Tree.switchTo('b1x-end'))).resolves.toEqual({ status: 'accepted' });
    await following;
    expect(chat.frames).toMatchObject([
      { type: 'snapshot', transcript: { messages: [{ id: 'u1', text: 'hello' }] } },
      { type: 'snapshot', transcript: { messages: [{ id: 'u9', text: 'other branch' }] } },
    ]);
    expect(connector.backend.sent(Chat.eventsRoute)).toHaveLength(1);
  });

  it.each([
    { name: 'ends without a hydration', reply: FakeBackend.events({ type: 'STATE_SNAPSHOT' }) },
    { name: 'reports RUN_ERROR before the hydration', reply: FakeBackend.events({ type: 'RUN_ERROR' }) },
  ])('fails when the connect stream $name', async ({ reply }) => {
    const connector = await Connector.start();
    connector.thread().backend.reply(Connector.connectRoute, reply);
    const chat = new Chat(connector);
    await expect(chat.follow(() => false)).rejects.toThrow('The host did not provide a chat transcript.');
    expect(chat.frames).toEqual([]);
  });

  it('fails with the backend error text when the thread is gone', async () => {
    const connector = await Connector.start();
    connector.backend.reply(Connector.threadRoute, FakeBackend.json({ message: 'Not found' }, 404));
    await expect(new Chat(connector).follow(() => false)).rejects.toThrow('The thread no longer exists on this host.');
  });
});
