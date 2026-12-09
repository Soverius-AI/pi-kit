import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { SessionArchive } from './session-archive';
import { Connector } from './testing/connector';
import { FakeBackend, type BackendReply } from './testing/fake-backend';

class Recording {
  static readonly host = '6f1c2a4e-8b7d-4c3a-9e5f-0a1b2c3d4e5f';
  static readonly path = `/api/remote/cloud/hosts/${Recording.host}/session-archive`;
  static readonly policyRoute = `GET ${Recording.path}`;
  static readonly uploadRoute = `POST ${Recording.path}`;
  static readonly catalogRoute = 'GET /api/threads?archived=1';
  static readonly relayKey = { authorization: `Bearer ${Connector.key}` };
  static readonly enabled = FakeBackend.json({ enabled: true });
  static readonly secret = `sk-ant-${'a'.repeat(30)}`;
  private static readonly Captured = z.object({ threadId: z.string() });
  private static readonly Uploaded = z.object({ thread: z.string() });

  private readonly stop = new AbortController();
  private readonly archive: SessionArchive;

  private constructor(
    readonly connector: Connector,
    readonly relay: FakeBackend,
  ) {
    this.archive = new SessionArchive(
      `http://127.0.0.1:${relay.port}`,
      Recording.host,
      Connector.key,
      connector.client,
    );
    onTestFinished(() => this.stop.abort());
  }

  get backend(): FakeBackend {
    return this.connector.backend;
  }

  get captured(): string[] {
    return this.backend.sent(Connector.connectRoute).map(({ body }) => Recording.Captured.parse(body).threadId);
  }

  get uploaded(): string[] {
    return this.relay.sent(Recording.uploadRoute).map(({ body }) => Recording.Uploaded.parse(body).thread);
  }

  static async start(policy: BackendReply = Recording.enabled): Promise<Recording> {
    const recording = new Recording(await Connector.start({ managed: true }), await FakeBackend.start());
    recording.relay.reply(Recording.policyRoute, policy).reply(Recording.uploadRoute, FakeBackend.json({}));
    return recording;
  }

  static thread(id: string, updatedAt: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { id, title: id, updatedAt, running: false, cwd: '/work/pi-kit', ...extra };
  }

  static hydrations(messages: Record<string, unknown[] | undefined>): BackendReply {
    return (response, request) => {
      const found = messages[Recording.Captured.parse(request.body).threadId];
      FakeBackend.events(found ? Connector.hydrate({ messages: found }) : { type: 'RUN_ERROR' })(response, request);
    };
  }

  catalog(...threads: Record<string, unknown>[]): this {
    this.backend.reply(Recording.catalogRoute, FakeBackend.json(threads));
    return this;
  }

  async watch(until: Promise<void>, settle = 150): Promise<void> {
    const watching = this.archive.watch(this.stop.signal);
    await until;
    await delay(settle);
    this.stop.abort();
    await watching;
  }
}

describe('SessionArchive', () => {
  it('asks the relay for the archive policy, captures a changed session and uploads it redacted', async () => {
    const recording = await Recording.start();
    recording.catalog(Recording.thread('thread-1', 5, { title: `Deploy with ${Recording.secret}` }));
    recording.connector.transcript({
      messages: [
        { id: 'u1', role: 'user', content: `use ${Recording.secret}` },
        { id: 's1', role: 'system', content: 'be brief' },
        { role: 'assistant', content: 'no id' },
        { id: 'a1', role: 'assistant', content: 'done', toolCalls: [{ id: 't1', function: { name: 'bash' } }] },
        { id: 'r1', role: 'tool', toolCallId: 't1', content: 'ok' },
      ],
    });
    await recording.watch(recording.relay.received(Recording.uploadRoute));
    expect(recording.relay.requests).toEqual([
      { method: 'GET', path: Recording.path, headers: Recording.relayKey },
      {
        method: 'POST',
        path: Recording.path,
        headers: { ...Recording.relayKey, 'content-type': 'application/json' },
        body: {
          thread: 'thread-1',
          title: 'Deploy with [redacted anthropic key …aaaa]',
          updatedAt: 5,
          messages: [
            { id: 'u1', role: 'user', content: 'use [redacted anthropic key …aaaa]' },
            { id: 'a1', role: 'assistant', content: 'done', toolCalls: [{ id: 't1', function: { name: 'bash' } }] },
            { id: 'r1', role: 'tool', toolCallId: 't1', content: 'ok' },
          ],
          truncated: false,
        },
      },
    ]);
    expect(recording.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads?archived=1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/connect',
        headers: Connector.hydrated,
        body: Connector.input(expect.stringMatching(/^[0-9a-f-]{36}$/)),
      },
    ]);
  });

  it.each([
    { name: 'the team has the archive switched off', policy: FakeBackend.json({ enabled: false }) },
    { name: 'the relay refuses the policy request', policy: FakeBackend.json({ message: 'Forbidden.' }, 403) },
    { name: 'the relay answers with an unexpected shape', policy: FakeBackend.json({ enabled: true, extra: 1 }) },
  ])('leaves the backend alone when $name', async ({ policy }) => {
    const recording = await Recording.start(policy);
    await recording.watch(recording.relay.received(Recording.policyRoute));
    expect(recording.backend.requests).toEqual([]);
    expect(recording.relay.log).toEqual([Recording.policyRoute]);
  });

  it('uploads nothing when the backend does not list its threads', async () => {
    const recording = await Recording.start();
    recording.backend.reply(Recording.catalogRoute, FakeBackend.json({ message: 'backend detail' }, 500));
    await recording.watch(recording.backend.received(Recording.catalogRoute));
    expect(recording.backend.log).toEqual([Recording.catalogRoute]);
    expect(recording.uploaded).toEqual([]);
  });

  it('captures four sessions per pass, running ones first and then the most recently updated', async () => {
    const recording = await Recording.start();
    const message = [{ id: 'u1', role: 'user', content: 'hello' }];
    recording.catalog(
      Recording.thread('idle-1', 1),
      Recording.thread('idle-5', 5),
      Recording.thread('idle-3', 3),
      Recording.thread('running-0', 0, { running: true }),
      Recording.thread('idle-4', 4),
      Recording.thread('idle-2', 2),
    );
    recording.backend.reply(
      Connector.connectRoute,
      Recording.hydrations({
        'idle-1': message,
        'idle-2': message,
        'idle-3': message,
        'idle-4': message,
        'idle-5': message,
        'running-0': message,
      }),
    );
    await recording.watch(recording.relay.received(Recording.uploadRoute, 4));
    expect(recording.captured).toEqual(['running-0', 'idle-5', 'idle-4', 'idle-3']);
    expect(recording.uploaded).toEqual(['running-0', 'idle-5', 'idle-4', 'idle-3']);
  });

  it('skips a session without messages and one whose hydration fails, and names an untitled session', async () => {
    const recording = await Recording.start();
    recording.catalog(
      Recording.thread('failing', 3),
      Recording.thread('empty', 2),
      Recording.thread('untitled', 1, { title: null }),
    );
    recording.backend.reply(
      Connector.connectRoute,
      Recording.hydrations({ empty: [], untitled: [{ id: 'u1', role: 'user', content: 'hello' }] }),
    );
    await recording.watch(recording.relay.received(Recording.uploadRoute));
    expect(recording.captured).toEqual(['failing', 'empty', 'untitled']);
    expect(recording.relay.sent(Recording.uploadRoute).map(({ body }) => body)).toEqual([
      {
        thread: 'untitled',
        title: 'Untitled session',
        updatedAt: 1,
        messages: [{ id: 'u1', role: 'user', content: 'hello' }],
        truncated: false,
      },
    ]);
  });

  it('leaves a message larger than the 768 KiB budget out and marks the snapshot as truncated', async () => {
    const recording = await Recording.start();
    recording.catalog(Recording.thread('thread-1', 5));
    recording.connector.transcript({
      messages: [
        { id: 'u1', role: 'user', content: 'x'.repeat(800 * 1024) },
        { id: 'a1', role: 'assistant', content: 'done' },
      ],
    });
    await recording.watch(recording.relay.received(Recording.uploadRoute));
    expect(recording.relay.sent(Recording.uploadRoute)[0].body).toEqual({
      thread: 'thread-1',
      title: 'thread-1',
      updatedAt: 5,
      messages: [{ id: 'a1', role: 'assistant', content: 'done' }],
      truncated: true,
    });
  });

  it('on the next pass captures only running sessions again and uploads nothing that is unchanged', async () => {
    const recording = await Recording.start();
    const message = [{ id: 'u1', role: 'user', content: 'hello' }];
    recording.catalog(Recording.thread('idle', 2), Recording.thread('running', 1, { running: true }));
    recording.backend.reply(Connector.connectRoute, Recording.hydrations({ idle: message, running: message }));
    await recording.watch(recording.backend.received(Connector.connectRoute, 3));
    expect(recording.captured).toEqual(['running', 'idle', 'running']);
    expect(recording.uploaded).toEqual(['running', 'idle']);
    expect(recording.relay.sent(Recording.policyRoute)).toHaveLength(2);
  }, 10_000);
});
