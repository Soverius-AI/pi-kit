import { workbenchBody, WORKBENCH_CONNECT } from '@pi-kit/protocol';
import type { RemoteUsageFrame, WorkbenchReply } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Connector } from './testing/connector';
import { FakeBackend, HeldStream } from './testing/fake-backend';
import { FrameLog } from './testing/frame-log';
import { BackendClient } from './backend-client';
import { WorkbenchStreams } from './workbench-streams';

class Workbench {
  static readonly threadsRoute = 'GET /api/threads?archived=1';
  static readonly headers = { ...Connector.bearer, 'content-type': 'application/json' };

  readonly frames = new FrameLog<WorkbenchReply | RemoteUsageFrame>();
  readonly streams: WorkbenchStreams;

  private constructor(
    readonly backend: FakeBackend,
    managed: boolean,
    control: boolean,
  ) {
    this.streams = new WorkbenchStreams(
      new BackendClient(backend.port, FakeBackend.token, managed ? Connector.key : undefined),
      control,
      async (frame) => this.frames.push(frame),
    );
  }

  static async start(options: { managed?: boolean; control?: boolean; reachable?: boolean } = {}): Promise<Workbench> {
    const backend = await FakeBackend.start();
    if (options.reachable === false) await backend.stop();
    return new Workbench(backend, options.managed ?? true, options.control ?? true);
  }

  static request(method: string, path: string, extra: Record<string, unknown> = {}) {
    return { type: 'workbench', id: randomUUID(), method, path, ...extra };
  }

  static run(withPolicy = true) {
    const body = { threadId: Connector.thread, runId: randomUUID(), messages: [], forwardedProps: { effort: 'high' } };
    return {
      ...Workbench.request('POST', '/api/copilotkit/agent/pi/run'),
      body,
      ...(withPolicy ? { policy: Connector.policy } : {}),
    };
  }

  async forward(request: { id: string }): Promise<(WorkbenchReply | RemoteUsageFrame)[]> {
    expect(this.streams.handle(request)).toBe(true);
    await this.frames.seen((frame) => frame.type === 'workbenchEnd' && frame.id === request.id);
    await Connector.flush();
    return this.frames.all;
  }

  chunks(): Buffer[] {
    return this.frames.all.flatMap((frame) =>
      frame.type === 'workbenchChunk' ? [Buffer.from(frame.data, 'base64')] : [],
    );
  }

  body(): string {
    return Buffer.concat(this.chunks()).toString();
  }
}

describe('WorkbenchStreams', () => {
  it('builds the directory from hosted rooms without requesting the paired directory', async () => {
    const workbench = await Workbench.start({ control: false });
    const room = {
      id: randomUUID(),
      hostInstanceId: randomUUID(),
      title: 'Personal',
      repository: '',
      baseCommit: '',
      waiting: 0,
      createdAt: 1,
    };
    workbench.backend.reply('GET /api/rooms', FakeBackend.json([room]));
    await workbench.forward(Workbench.request('GET', '/api/rooms/directory'));
    expect(workbench.backend.requests.map((request) => request.path)).toEqual(['/api/rooms']);
    expect(JSON.parse(workbench.body())).toEqual([
      { room, local: true, hostReachable: true, hostName: '', lastSeenAt: expect.any(Number) },
    ]);
  });

  it('leaves messages that are not workbench frames to the caller', async () => {
    const workbench = await Workbench.start();
    expect(workbench.streams.handle({ version: 1, type: 'followChat', id: randomUUID(), threadId: 'thread-1' })).toBe(
      false,
    );
    expect(workbench.streams.handle({ type: 'workbench', id: 'not-a-uuid', method: 'GET', path: '/api/threads' })).toBe(
      false,
    );
    expect(workbench.streams.handle({ ...Workbench.request('GET', '/api/threads'), extra: true })).toBe(false);
    expect(workbench.frames.all).toEqual([]);
  });

  it('forwards a read with the backend token and streams the answer back as headers, chunks and an end', async () => {
    const workbench = await Workbench.start({ control: false });
    workbench.backend.reply(
      Workbench.threadsRoute,
      FakeBackend.text('[{"id":"thread-1"}]', 200, 'application/json; charset=utf-8'),
    );
    const request = Workbench.request('GET', '/api/threads?archived=1');
    await expect(workbench.forward(request)).resolves.toEqual([
      { type: 'workbenchHeaders', id: request.id, status: 200, contentType: 'application/json' },
      { type: 'workbenchChunk', id: request.id, data: Buffer.from('[{"id":"thread-1"}]').toString('base64') },
      { type: 'workbenchEnd', id: request.id },
    ]);
    expect(workbench.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads?archived=1', headers: Workbench.headers },
    ]);
  });

  it.each(['/api/workspaces/%2Fprojects%2Fapp/tree?dir=src%2Flib'])(
    'relays a read-only nested file request unchanged, %s',
    async (path) => {
      const workbench = await Workbench.start({ control: false });
      workbench.backend.reply('GET ' + path, FakeBackend.json({ ok: true }));
      await workbench.forward(Workbench.request('GET', path));
      expect(JSON.parse(workbench.body())).toEqual({ ok: true });
    },
  );
  it('forwards a write with its body when the host allows control', async () => {
    const workbench = await Workbench.start();
    workbench.backend.reply('PATCH /api/threads/thread-1', FakeBackend.json({ id: 'thread-1', title: 'Renamed' }));
    const request = Workbench.request('PATCH', '/api/threads/thread-1', { body: { title: 'Renamed' } });
    await expect(workbench.forward(request)).resolves.toMatchObject([
      { type: 'workbenchHeaders', status: 200 },
      { type: 'workbenchChunk' },
      { type: 'workbenchEnd', id: request.id },
    ]);
    expect(workbench.backend.requests).toEqual([
      { method: 'PATCH', path: '/api/threads/thread-1', headers: Workbench.headers, body: { title: 'Renamed' } },
    ]);
  });

  it('carries only a valid replay cursor from the Cloud workbench into a hydrated connect', async () => {
    const workbench = await Workbench.start({ control: false });
    const body = { threadId: Connector.thread, runId: randomUUID() };
    const cursor = randomUUID() + ':42';
    expect(workbenchBody(WORKBENCH_CONNECT, body, 'invalid')).toBe(body);
    expect(workbenchBody('/api/copilotkit/agent/pi/run', body, cursor)).toBe(body);
    workbench.backend.reply(Connector.connectRoute, FakeBackend.events(Connector.hydrate({ messages: [] })));
    await workbench.forward(
      Workbench.request('POST', WORKBENCH_CONNECT, { body: workbenchBody(WORKBENCH_CONNECT, body, cursor) }),
    );
    expect(workbench.backend.requests).toEqual([
      {
        method: 'POST',
        path: WORKBENCH_CONNECT,
        headers: { ...Workbench.headers, 'x-pi-kit-hydrate': '1', 'x-pi-kit-replay-cursor': cursor },
        body,
      },
    ]);
  });

  it('lets a host without control hydrate a chat through the connect endpoint, without the connector key', async () => {
    const workbench = await Workbench.start({ control: false });
    const activity = {
      role: 'activity',
      id: 'ui:1',
      activityType: 'generative-ui-surface',
      content: { surfaceId: 'video' },
    };
    workbench.backend.reply(Connector.connectRoute, FakeBackend.events(Connector.hydrate({ messages: [activity] })));
    const body = { threadId: Connector.thread, runId: randomUUID() };
    await workbench.forward(Workbench.request('POST', '/api/copilotkit/agent/pi/connect', { body }));
    expect(workbench.body()).toContain(JSON.stringify(activity));
    expect(workbench.frames.all[0]).toMatchObject({ status: 200, contentType: 'text/event-stream' });
    expect(workbench.backend.requests).toEqual([
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/connect',
        headers: { ...Workbench.headers, 'x-pi-kit-hydrate': '1' },
        body,
      },
    ]);
  });

  it.each([
    {
      name: 'a host that is not enrolled',
      options: { managed: false },
      request: Workbench.request('GET', '/api/threads'),
    },
    { name: 'a route outside the workbench', options: {}, request: Workbench.request('GET', '/api/terminal') },
    {
      name: 'a write on a host without control',
      options: { control: false },
      request: Workbench.request('PATCH', '/api/threads/thread-1', { body: { title: 'Renamed' } }),
    },
    { name: 'a run on a host without control', options: { control: false }, request: Workbench.run() },
    { name: 'a run without a team policy', options: {}, request: Workbench.run(false) },
    {
      name: 'a compaction without a team policy',
      options: {},
      request: Workbench.request('POST', '/api/threads/thread-1/compact', { body: {} }),
    },
  ])('ends $name as failed without calling the backend', async ({ options, request }) => {
    const workbench = await Workbench.start(options);
    await expect(workbench.forward(request)).resolves.toEqual([{ type: 'workbenchEnd', id: request.id, failed: true }]);
    expect(workbench.backend.requests).toEqual([]);
  });

  it.each([
    ['a room message', '/api/rooms/8a474c1d-39d5-48a5-b80e-31185c6f90df/messages', { text: 'Read', route: 'lead' }],
    ['a compaction', '/api/threads/thread-1/compact', { instructions: 'Keep the plan.' }],
    ['a branch summary', '/api/threads/thread-1/navigate', { targetId: 'entry-7', summarize: true }],
  ])(
    'forwards %s with the connector key and the team policy, so the model call runs under it',
    async (_, path, body) => {
      const workbench = await Workbench.start();
      workbench.backend.reply(`POST ${path}`, FakeBackend.json({ ok: true }, 201));
      const request = Workbench.request('POST', path, { body, policy: Connector.policy });
      await expect(workbench.forward(request)).resolves.toMatchObject([
        { type: 'workbenchHeaders', status: 201 },
        { type: 'workbenchChunk' },
        { type: 'workbenchEnd', id: request.id },
      ]);
      expect(workbench.backend.requests).toEqual([
        {
          method: 'POST',
          path,
          headers: { ...Workbench.headers, 'x-pi-kit-connector': Connector.key },
          body: { ...body, piKitRemoteTeamPolicy: Connector.policy },
        },
      ]);
    },
  );

  it('checks the thread, runs with the connector key and the team policy and reports the usage of the run', async () => {
    const workbench = await Workbench.start();
    const usage = {
      type: 'ACTIVITY_SNAPSHOT',
      messageId: 'usage:m1',
      activityType: 'pi.turn_usage',
      content: {
        input: 100,
        output: 20,
        cacheRead: 5,
        cacheWrite: 1,
        cost: 0.25,
        provider: 'anthropic',
        model: 'claude-x',
      },
    };
    workbench.backend
      .reply(Connector.threadRoute, FakeBackend.json({ id: Connector.thread }))
      .reply(Connector.runRoute, Connector.started(usage, { type: 'RUN_FINISHED' }));
    const request = Workbench.run();
    const frames = await workbench.forward(request);
    await workbench.frames.seen((frame) => frame.type === 'usage');
    expect(frames[0]).toEqual({
      type: 'workbenchHeaders',
      id: request.id,
      status: 200,
      contentType: 'text/event-stream',
    });
    expect(frames.slice(-2)).toEqual([
      { type: 'workbenchEnd', id: request.id },
      {
        version: 1,
        type: 'usage',
        threadId: Connector.thread,
        operationId: request.body.runId,
        status: 'measured',
        measurement: {
          lines: [
            {
              provider: 'anthropic',
              model: 'claude-x',
              requests: 1,
              input: 100,
              output: 20,
              cacheRead: 5,
              cacheWrite: 1,
              cost: 0.25,
            },
          ],
        },
      },
    ]);
    expect(workbench.body()).toBe(
      [{ type: 'RUN_STARTED', threadId: Connector.thread, runId: request.body.runId }, usage, { type: 'RUN_FINISHED' }]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(''),
    );
    expect(workbench.backend.requests).toEqual([
      { method: 'GET', path: '/api/threads/thread-1', headers: Connector.bearer },
      {
        method: 'POST',
        path: '/api/copilotkit/agent/pi/run',
        headers: { ...Workbench.headers, 'x-pi-kit-connector': Connector.key },
        body: { ...request.body, piKitRemoteTeamPolicy: Connector.policy },
      },
    ]);
  });

  it('reports the usage of a run that starts under another run id as unavailable', async () => {
    const workbench = await Workbench.start();
    workbench.backend
      .reply(Connector.threadRoute, FakeBackend.json({ id: Connector.thread }))
      .reply(
        Connector.runRoute,
        FakeBackend.events({ type: 'RUN_STARTED', runId: 'another-run' }, { type: 'RUN_FINISHED' }),
      );
    const request = Workbench.run();
    const frames = await workbench.forward(request);
    await workbench.frames.seen((frame) => frame.type === 'usage');
    expect(frames.slice(-2)).toEqual([
      { type: 'workbenchEnd', id: request.id },
      { version: 1, type: 'usage', threadId: Connector.thread, operationId: request.body.runId, status: 'unavailable' },
    ]);
  });

  it('ends a run for a thread the backend does not know as failed, without a run or a usage frame', async () => {
    const workbench = await Workbench.start();
    workbench.backend.reply(Connector.threadRoute, FakeBackend.json({ message: 'Not found' }, 404));
    const request = Workbench.run();
    await expect(workbench.forward(request)).resolves.toEqual([{ type: 'workbenchEnd', id: request.id, failed: true }]);
    expect(workbench.backend.log).toEqual([Connector.threadRoute]);
  });

  it('passes an error status of the backend through with its body', async () => {
    const workbench = await Workbench.start();
    workbench.backend.reply(Workbench.threadsRoute, FakeBackend.json({ message: 'backend detail' }, 500));
    const request = Workbench.request('GET', '/api/threads?archived=1');
    await expect(workbench.forward(request)).resolves.toEqual([
      { type: 'workbenchHeaders', id: request.id, status: 500, contentType: 'application/json' },
      { type: 'workbenchChunk', id: request.id, data: Buffer.from('{"message":"backend detail"}').toString('base64') },
      { type: 'workbenchEnd', id: request.id },
    ]);
  });

  it('ends a response of another content type as failed', async () => {
    const workbench = await Workbench.start();
    workbench.backend.reply(Workbench.threadsRoute, FakeBackend.text('<html></html>', 200, 'text/html'));
    const request = Workbench.request('GET', '/api/threads?archived=1');
    await expect(workbench.forward(request)).resolves.toEqual([{ type: 'workbenchEnd', id: request.id, failed: true }]);
  });

  it('ends a request as failed when the backend is unreachable', async () => {
    const workbench = await Workbench.start({ reachable: false });
    const request = Workbench.request('GET', '/api/threads');
    await expect(workbench.forward(request)).resolves.toEqual([{ type: 'workbenchEnd', id: request.id, failed: true }]);
  });

  it('splits the body into chunks of at most 24 KiB', async () => {
    const workbench = await Workbench.start();
    const body = 'x'.repeat(100_000);
    workbench.backend.reply(Workbench.threadsRoute, FakeBackend.text(body));
    await workbench.forward(Workbench.request('GET', '/api/threads?archived=1'));
    expect(workbench.frames.all[0]).toMatchObject({ contentType: 'text/plain' });
    expect(workbench.chunks().length).toBeGreaterThanOrEqual(5);
    expect(Math.max(...workbench.chunks().map((chunk) => chunk.length))).toBeLessThanOrEqual(24 * 1024);
    expect(workbench.body()).toBe(body);
  });

  it('stops a request on a cancel frame without sending an end', async () => {
    const workbench = await Workbench.start();
    const held = new HeldStream();
    workbench.backend.reply(Workbench.threadsRoute, held.reply);
    const request = Workbench.request('GET', '/api/threads?archived=1');
    expect(workbench.streams.handle(request)).toBe(true);
    await workbench.frames.seen((frame) => frame.type === 'workbenchHeaders');
    expect(workbench.streams.handle({ type: 'workbenchCancel', id: request.id })).toBe(true);
    await held.closed;
    await Connector.flush();
    expect(workbench.frames.all).toEqual([
      { type: 'workbenchHeaders', id: request.id, status: 200, contentType: 'text/event-stream' },
    ]);
    expect(workbench.streams.handle({ type: 'workbenchCancel', id: randomUUID() })).toBe(true);
  });

  it('stops every request on close without sending an end', async () => {
    const workbench = await Workbench.start();
    const held = new HeldStream();
    workbench.backend.reply(Workbench.threadsRoute, held.reply);
    workbench.streams.handle(Workbench.request('GET', '/api/threads?archived=1'));
    await workbench.frames.seen((frame) => frame.type === 'workbenchHeaders');
    workbench.streams.close();
    await held.closed;
    await Connector.flush();
    expect(workbench.frames.all.map(({ type }) => type)).toEqual(['workbenchHeaders']);
  });

  it('refuses a request id that is still in flight without a frame, so the first request finishes undisturbed', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const workbench = await Workbench.start();
    const held = new HeldStream();
    workbench.backend.reply(Workbench.threadsRoute, held.reply);
    const request = Workbench.request('GET', '/api/threads?archived=1');
    workbench.streams.handle(request);
    await workbench.frames.seen((frame) => frame.type === 'workbenchHeaders');
    expect(workbench.streams.handle({ ...request })).toBe(true);
    await Connector.flush();
    expect(workbench.frames.all).toEqual([
      { type: 'workbenchHeaders', id: request.id, status: 200, contentType: 'text/event-stream' },
    ]);
    held.end();
    await workbench.frames.seen((frame) => frame.type === 'workbenchEnd');
    expect(workbench.frames.all).toEqual([
      { type: 'workbenchHeaders', id: request.id, status: 200, contentType: 'text/event-stream' },
      { type: 'workbenchEnd', id: request.id },
    ]);
    expect(workbench.backend.requests).toHaveLength(1);
    expect(logged.mock.calls).toEqual([
      ['[remote-connector] workbench: A request repeated an id that is still in flight.'],
    ]);
    logged.mockRestore();
  });
});
