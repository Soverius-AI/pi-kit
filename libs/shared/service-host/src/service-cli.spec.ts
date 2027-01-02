import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { RpcPeer } from './host-channel';
import { instanceKeyFile } from './instance-key-sealing';
import { type CliContext, runCli } from './service-cli';
import { WatchdogSettings } from './watchdog-settings';

const TOKEN = 'b'.repeat(32);

function profile() {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'pk-cli-'));
  onTestFinished(() => dir.remove());
  return dir.path;
}

function context(host: RpcPeer | undefined, dataDir = tmpdir()): CliContext {
  return {
    version: '0.0.0',
    serviceName: 'test',
    dataDir,
    logDir: tmpdir(),
    manager: undefined,
    discover: () =>
      host ? { pid: 1, version: '0.0.0', level: 'login', socket: 's', token: 't', startedAt: 'now' } : undefined,
    connect: async () => {
      if (!host) throw new Error('unexpected connection');
      return host;
    },
    tail: () => undefined,
    sleep: async () => undefined,
  };
}

function terminal(input?: string) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (text: string) => void out.push(text),
      err: (text: string) => void err.push(text),
      readLine: async () => input,
      interactive: input !== undefined,
    },
  };
}

interface Request {
  method: string;
  path: string;
  authorization?: string;
  body: unknown;
}

// Exercise HTTP serialization, authorization and streaming through the CLI's actual client.
async function backend(
  handle: (request: Request, res: ServerResponse, json: (body: unknown, status?: number) => void) => void,
) {
  const asked: Request[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const request = {
      method: req.method ?? '',
      path: req.url ?? '',
      authorization: req.headers.authorization,
      body: raw ? JSON.parse(raw) : undefined,
    };
    asked.push(request);
    handle(request, res, (body, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)),
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  onTestFinished(
    () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  );
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const peer = { call: async () => ({ url, port: 0, token: TOKEN }), close: () => undefined } as unknown as RpcPeer;
  return { asked, ctx: context(peer) };
}

describe('pi-kit peers', () => {
  const pairId = randomUUID();
  const manager = {
    self: { instanceId: randomUUID(), name: 'server', protocolVersion: 1 },
    keyInitialized: true,
    peers: [],
    requests: [
      {
        pairId,
        name: 'laptop',
        origin: 'https://laptop.tail0.ts.net',
        fingerprint: 'f'.repeat(43),
        confirmationCode: '123456',
        expiresAt: Date.now() + 300_000,
      },
    ],
  };

  it('pairs using the host token, reading the invitation from stdin', async () => {
    const { asked, ctx } = await backend(({ method }, _, json) =>
      method === 'DELETE' ? json({ message: 'No such request.' }, 400) : json(manager),
    );
    const connect = terminal('pi-kit-invitation-secret');
    expect(await runCli(['peers', 'connect'], { ...connect.io, interactive: false }, ctx)).toBe(0);
    expect(connect.out.join('')).toContain('code 123456');

    const approve = terminal();
    expect(await runCli(['peers', 'approve', pairId, '--allow-relay'], approve.io, ctx)).toBe(0);

    const reject = terminal();
    expect(await runCli(['peers', 'reject', pairId], reject.io, ctx)).toBe(1);
    expect(reject.err.join('')).toContain('No such request.');

    expect(asked).toEqual([
      {
        method: 'POST',
        path: '/api/instances/connect',
        authorization: `Bearer ${TOKEN}`,
        body: { invitation: 'pi-kit-invitation-secret', allowRelay: false },
      },
      {
        method: 'POST',
        path: `/api/instances/requests/${pairId}/approve`,
        authorization: `Bearer ${TOKEN}`,
        body: { allowRelay: true },
      },
      {
        method: 'DELETE',
        path: `/api/instances/requests/${pairId}`,
        authorization: `Bearer ${TOKEN}`,
        body: undefined,
      },
    ]);
  });

  it('turns the owner-only key file on only with explicit consent', async () => {
    const dir = profile();
    const ctx = context(undefined, join(dir, 'pi-kit'));

    expect(await runCli(['peers', 'key-file'], terminal().io, ctx)).toBe(2);
    await expect(stat(instanceKeyFile(ctx.dataDir))).rejects.toMatchObject({ code: 'ENOENT' });

    expect(await runCli(['peers', 'key-file', '--yes'], terminal().io, ctx)).toBe(0);
    if (process.platform !== 'win32') expect((await stat(instanceKeyFile(ctx.dataDir))).mode & 0o777).toBe(0o600);
  });
});

describe('pi-kit login and model', () => {
  const openai = { id: 'openai', name: 'OpenAI', methods: ['api_key'], configured: false, stored: false };
  const overview = {
    settings: { defaultProvider: 'ollama', defaultModel: 'llama3' },
    models: [{ provider: 'ollama', id: 'qwen3', name: 'Qwen 3', reasoning: false, available: true }],
    keybindings: [],
    piVersion: '1.4.0',
  };

  function settings(providers = [openai], finishLogin = true) {
    let stream: ServerResponse | undefined;
    let answered = false;
    return backend(({ path, method, body }, res, json) => {
      if (path.startsWith('/api/pi-settings') && method === 'GET')
        return json({
          ...overview,
          providers: providers.map((provider) => ({
            ...provider,
            ...(answered ? { credential: { type: 'api_key', store: 'auth.json' } } : {}),
          })),
        });
      if (path === '/api/auth/login') return json({ id: 'L1' }, 201);
      if (path === '/api/auth/login/L1/events') {
        stream = res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        stream.write(`${JSON.stringify({ type: 'prompt', promptId: 'p1', kind: 'secret', message: 'API key' })}\n`);
        return;
      }
      if (path === '/api/auth/login/L1/answer') {
        answered = true;
        stream?.end(finishLogin ? `${JSON.stringify({ type: 'done' })}\n` : undefined);
        return json({});
      }
      if (path === '/api/auth/login/L1/cancel') {
        stream?.end(`${JSON.stringify({ type: 'error', message: 'cancelled' })}\n`);
        return json({});
      }
      if (path === '/api/setup/local/test')
        return json({
          ok: true,
          kind: 'ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          models: ['qwen3', 'llama3'],
        });
      if (path === '/api/setup/local/save')
        return json({ provider: (body as { provider: string }).provider, models: 2, path: '/x' });
      if (path === '/api/pi-settings' && method === 'PATCH') return json(overview.settings);
      json({ message: 'not found' }, 404);
    });
  }
  function prompt(interactive: boolean) {
    const { io, ...output } = terminal('typed in the clear');
    return { ...output, io: { ...io, interactive, readSecret: async () => 'sk-test' } };
  }
  it.each([
    ['openai', ['openai']],
    ['qwen-token-plan-individual-cn', ['qwen', '--region=china', '--api-key']],
    ['minimax-cn', ['minimax', '--region', 'cn', '--api-key']],
  ] as const)('uses the masked reader for %s and keeps the key out of output', async (id, args) => {
    const { asked, ctx } = await settings([
      { ...openai, id },
      ...(id === 'minimax-cn' ? [{ ...openai, id: 'minimax' }] : []),
    ]);
    const { out, err, io } = prompt(true);
    expect(await runCli(['login', ...args], io, ctx)).toBe(0);
    expect(asked.find((call) => call.path === '/api/auth/login')?.body).toEqual({ provider: id, type: 'api_key' });
    expect(asked.find((call) => call.path === '/api/auth/login/L1/answer')?.body).toEqual({
      promptId: 'p1',
      value: 'sk-test',
    });
    expect(out.join('')).toContain('the credential is in auth.json');
    expect([...out, ...err].join('')).not.toContain('sk-test');
  });
  it('never silently ignores an unsupported region', async () => {
    const { asked, ctx } = await settings();
    const { err, io } = prompt(true);
    expect(await runCli(['login', 'openai', '--region=ap-southeast-1', '--api-key'], io, ctx)).toBe(2);
    expect(asked.some((call) => call.path === '/api/auth/login')).toBe(false);
    expect(err.join('')).toMatch(/region/i);
  });

  it.each([
    ['--region', 'cn', '--api-key'],
    ['openai', '--region'],
    ['openai', '--region='],
    ['openai', '--region', '--api-key'],
    ['openai', '--region', 'cn', '--region', 'global'],
    ['openai', '--api-key', '--oauth'],
    ['openai', '--key', 'never-accept-secrets-in-argv'],
    ['openai', '--api-key', 'never-accept-secrets-in-argv'],
  ])('rejects invalid login arguments before starting a flow: %j', async (...args) => {
    const ctx = context(undefined);
    const discover = vi.spyOn(ctx, 'discover');
    expect(await runCli(['login', ...args], prompt(true).io, ctx)).toBe(2);
    expect(discover).not.toHaveBeenCalled();
  });

  it('cancels instead of reading a secret with an echoed reader', async () => {
    const { asked, ctx } = await settings();
    const { io } = prompt(true);
    const readLine = vi.fn(async () => 'unsafe');
    expect(await runCli(['login', 'openai', '--api-key'], { ...io, readSecret: undefined, readLine }, ctx)).toBe(1);
    expect(readLine).not.toHaveBeenCalled();
    expect(asked.some((call) => call.path === '/api/auth/login/L1/cancel')).toBe(true);
  });

  it('does not claim sign-in succeeded if the stream ends before confirmation', async () => {
    const { ctx } = await settings([openai], false);
    const { out, err, io } = prompt(true);
    expect(await runCli(['login', 'openai'], io, ctx)).toBe(1);
    expect(out.join('')).not.toContain('Signed in');
    expect(err.join('')).toContain('ended before confirmation');
  });

  it('cancels a sign-in that asks questions when no one is at a terminal', async () => {
    const { asked, ctx } = await settings();
    const { err, io } = prompt(false);
    expect(await runCli(['login', 'openai'], io, ctx)).toBe(1);
    expect(asked.some((call) => call.path === '/api/auth/login/L1/cancel')).toBe(true);
    expect(asked.some((call) => call.path === '/api/auth/login/L1/answer')).toBe(false);
    expect(err.join('')).toContain('run it in a terminal');
  });

  it('adds a local model server and sets only an available model as the default', async () => {
    const { asked, ctx } = await settings();
    expect(await runCli(['login', '--local', 'http://127.0.0.1:11434'], prompt(false).io, ctx)).toBe(0);
    expect(asked.find((call) => call.path === '/api/setup/local/save')?.body).toEqual({
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['qwen3', 'llama3'],
    });
    expect(await runCli(['model', 'ollama/missing'], prompt(false).io, ctx)).toBe(2);
    expect(asked.some((call) => call.method === 'PATCH')).toBe(false);
    expect(await runCli(['model', 'ollama/qwen3'], prompt(false).io, ctx)).toBe(0);
    expect(asked.find((call) => call.method === 'PATCH')?.body).toEqual({
      defaultModel: { provider: 'ollama', modelId: 'qwen3' },
    });
  });
});

describe('pi-kit remote, pair and devices', () => {
  /** The host as `pi-kit` reaches it: every call it was asked, answered from `answers` (a function per method). */
  function host(answers: Record<string, (params: unknown) => unknown>) {
    const calls: Array<[string, unknown]> = [];
    const peer = {
      call: async (method: string, params?: unknown) => {
        calls.push([method, params]);
        const answer = answers[method];
        if (!answer) throw new Error(`unexpected ${method}`);
        return answer(params);
      },
      close: () => undefined,
    } as unknown as RpcPeer;

    return { calls, ctx: context(peer) };
  }
  const request = { id: 'r1', name: 'Phone', confirmationCode: '123456', expiresAt: Date.now() + 60_000 };

  it.each(['', 'https://cloud.example/setup/desktop#'])(
    'connects from the CLI with a code or link (%s)',
    async (prefix) => {
      const { ctx, calls } = host({ 'remote.cloud.connect': () => undefined });
      const origin = 'https://cloud.example';
      const code = 'x'.repeat(43);
      const { io, out } = terminal();
      const input = { ...io, readSecret: async () => ' ' + prefix + code + ' ' };
      expect(await runCli(['remote', 'cloud', 'connect', '--url', origin], input, ctx)).toBe(0);
      expect(calls).toEqual([['remote.cloud.connect', { origin, code }]]);
      expect(out.join('')).not.toContain(code);
    },
  );

  it('rejects links for other servers before sending anything to the host', async () => {
    const { ctx, calls } = host({});
    const input = { ...terminal().io, readSecret: async () => 'https://other.example/setup/desktop#' + 'x'.repeat(43) };
    expect(await runCli(['remote', 'cloud', 'connect', '--url', 'https://cloud.example'], input, ctx)).toBe(1);
    expect(calls).toEqual([]);
  });

  it('reports serving, or hands over the Tailscale approval link when Serve needs one', async () => {
    const serving = host({ 'remote.start': () => ({ state: 'serving', url: 'https://box.tail0.ts.net:8443' }) });
    const ok = terminal();
    expect(await runCli(['remote', 'enable', '--port', '8443'], ok.io, serving.ctx)).toBe(0);
    expect(serving.calls).toEqual([['remote.start', 8443]]);
    expect(ok.out.join('')).toContain('serving at https://box.tail0.ts.net:8443');

    const blocked = host({
      'remote.start': () => ({ state: 'error', message: 'Approve Tailscale Serve for this computer.' }),
      'remote.setupUrl': () => 'https://login.tailscale.com/f/serve?node=n1',
    });
    const approval = terminal();
    expect(await runCli(['remote', 'enable'], approval.io, blocked.ctx)).toBe(3);
    expect(approval.out.join('')).toContain('https://login.tailscale.com/f/serve?node=n1');
  });

  it.each([
    ['y', ['remote.approvePairing', 'r1']],
    ['n', ['remote.rejectPairing', 'r1']],
    [undefined, undefined],
  ])('pairs only on the owner’s answer after the code (%s)', async (answer, decision) => {
    let polls = 0;
    const { calls, ctx } = host({
      'remote.beginPairing': () => ({
        state: 'serving',
        url: 'https://box.tail0.ts.net:8443',
        pairing: { code: 'c', url: 'https://box.tail0.ts.net:8443/phone#c', expiresAt: Date.now() + 60_000 },
      }),
      'remote.status': () => ({ state: 'serving', requests: ++polls > 1 ? [request] : [] }),
      'remote.approvePairing': () => undefined,
      'remote.rejectPairing': () => undefined,
    });
    const { out, io } = terminal(answer);
    expect(await runCli(['pair'], io, ctx)).toBe(0);
    expect(out[0]).toBe('https://box.tail0.ts.net:8443/phone#c\n');
    expect(out.join('')).toContain('Its confirmation code is 123456');
    const decided = calls.filter(([method]) => method.endsWith('Pairing') && method !== 'remote.beginPairing');
    expect(decided).toEqual(decision ? [decision] : []);
    if (!decision) expect(out.join('')).toContain('pi-kit devices approve r1');
  });

  it.each([
    ['approve', 'remote.approvePairing'],
    ['reject', 'remote.rejectPairing'],
    ['revoke', 'remote.revokeDevice'],
  ])('devices %s acts on the id it is given', async (command, method) => {
    const { calls, ctx } = host({ [method]: () => undefined });
    expect(await runCli(['devices', command, 'd1'], terminal().io, ctx)).toBe(0);
    expect(calls).toEqual([[method, 'd1']]);
  });
});

describe('pi-kit watchdog', () => {
  function setup() {
    const { io, out } = terminal();
    return { ctx: context(undefined, profile()), io, printed: out };
  }
  it('is off by default and can be enabled or disabled before the host starts', async () => {
    const { ctx, printed, io } = setup();
    expect(await runCli(['watchdog', 'status'], io, ctx)).toBe(0);
    expect(printed.join('')).toContain('disabled');
    expect(await runCli(['watchdog', 'on'], io, ctx)).toBe(2);
    expect(await runCli(['watchdog', 'enable', 'extra'], io, ctx)).toBe(2);
    expect(WatchdogSettings.read(ctx.dataDir)).toBe(false);
    expect(await runCli(['watchdog', 'enable'], io, ctx)).toBe(0);
    expect(printed.at(-1)).toContain('Backend watchdog: enabled');
    expect(WatchdogSettings.read(ctx.dataDir)).toBe(true);
    expect(await runCli(['watchdog', 'disable'], io, ctx)).toBe(0);
    expect(WatchdogSettings.read(ctx.dataDir)).toBe(false);
  });

  it('keeps settings unchanged while unreachable and applies them when the host reconnects', async () => {
    const { ctx, io } = setup();
    const call = vi.fn(async () => ({ enabled: true, supported: true }));
    const close = vi.fn();
    ctx.discover = () => ({ pid: 1, version: '1.0.0', level: 'serve', startedAt: 'now', socket: 's', token: 't' });
    expect(await runCli(['watchdog', 'enable'], io, ctx)).toBe(1);
    expect(WatchdogSettings.read(ctx.dataDir)).toBe(false);
    ctx.connect = async () => ({ call, close }) as unknown as RpcPeer;
    expect(await runCli(['watchdog', 'enable'], io, ctx)).toBe(0);
    expect(call).toHaveBeenLastCalledWith('watchdog.set', true);
    expect(await runCli(['watchdog', 'status'], io, ctx)).toBe(0);
    expect(call).toHaveBeenLastCalledWith('watchdog.status', undefined);
    expect(await runCli(['watchdog', 'disable'], io, ctx)).toBe(0);
    expect(call).toHaveBeenLastCalledWith('watchdog.set', false);
    expect(close).toHaveBeenCalledTimes(3);
  });
});

describe('pi-kit rooms', () => {
  const ROOM = 'a6f1d2c3-4b5e-4f6a-8b7c-9d0e1f2a3b4c';
  const ACTION = 'b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  const TASK = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f';
  const room = {
    id: ROOM,
    title: 'Review pull requests',
    repository: 'github.com/acme/pi-kit',
    hostInstanceId: '0b6c5bb4-3b1e-4a36-9ad2-7f6f8a1c2d01',
    baseCommit: 'a'.repeat(40),
    waiting: 2,
    createdAt: 1,
  };
  const detail = {
    room,
    summary: '',
    lead: 'idle',
    leadThreadId: 'lead-1',
    projectFolder: '/srv/pi-kit',
    folder: '/data/rooms/a6f1d2c3',
    mode: 'assisted',
    paused: false,
    rehearsal: false,
    playbook: 'pr-review',
    stage: 'review',
    stages: ['collect', 'review', 'verdict'],
    actions: [
      { id: ACTION, kind: 'call', name: 'comment', summary: 'Post the review.', payload: {}, state: 'pending' },
      { id: 'd'.repeat(8), kind: 'call', name: 'label', summary: 'Done already.', payload: {}, state: 'done' },
    ],
    memory: [],
    leadQuestions: [{ id: 'q1', method: 'confirm', title: 'Run gh pr list?' }],
    events: [],
    tasks: [{ id: TASK, title: 'Add b', state: 'proposed', questions: [] }],
  };
  const playbook = {
    name: 'pr-review',
    origin: 'room',
    error: null,
    triggers: [
      { id: 'prs', kind: 'poll', every: '5m', cron: null, tool: 'open_prs', say: '', lastRun: null, nextRun: null },
    ],
  };
  const runs = [
    {
      id: 'run-2',
      roomId: ROOM,
      number: 2,
      cause: 'poll',
      trigger: 'prs',
      title: '1 new: 7',
      playbook: 'pr-review',
      stage: 'review',
      state: 'done',
      summary: 'Reviewed #7.',
      startedAt: 1_000,
      endedAt: 66_000,
      steps: [
        {
          seq: 1,
          kind: 'tool',
          name: 'show',
          detail: 'gh pr view 7',
          state: 'done',
          output: 'PR 7: Fix the watcher\n\nopen',
          startedAt: 1_000,
          endedAt: 3_000,
        },
        {
          seq: 2,
          kind: 'output',
          name: 'comment',
          detail: 'gh pr comment 7',
          state: 'waiting',
          output: null,
          startedAt: 3_000,
          endedAt: null,
        },
      ],
    },
  ];

  function rooms(settings: Record<string, unknown> = { 'collaboration.rooms': true }) {
    return backend(({ method, path }, res, json) => {
      if (path === '/api/settings') return json(settings);
      if (path.startsWith('/api/settings/')) return json({ key: 'collaboration.rooms', value: true });
      if (path === '/api/rooms' && method === 'GET') return json([room]);
      if (path === '/api/rooms') return json(room, 201);
      if (path.endsWith('/events?after=0'))
        return res.writeHead(200, { 'content-type': 'application/x-ndjson' }).end(
          [
            { type: 'lead', state: 'working' },
            { type: 'event', event: { actor: 'owner', text: 'Go.' } },
            { type: 'event', event: { actor: 'consultant', role: 'security', text: 'Fine.' } },
            { type: 'run', run: runs[0] },
            {
              type: 'live',
              live: { id: 'l1', actor: 'lead', role: null, text: '', reset: false, activity: 'room_call' },
            },
            {
              type: 'live',
              live: { id: 'l1', actor: 'lead', role: null, text: 'Two wait', reset: true, activity: null },
            },
            {
              type: 'live',
              live: { id: 'l1', actor: 'lead', role: null, text: ' on you.', reset: false, activity: null },
            },
            { type: 'live', live: { id: 'l1', actor: 'lead', role: null, text: '', reset: false, done: true } },
            { type: 'event', event: { actor: 'lead', kind: 'message', text: 'Two wait on you.' } },
            { type: 'event', event: { actor: 'lead', kind: 'message', text: 'And one more thing.' } },
            { type: 'lead', state: 'idle' },
          ]
            .map((line) => JSON.stringify(line))
            .join('\n\n') + '\n',
        );
      if (path.endsWith('/runs')) return json(runs);
      if (path.endsWith('/playbook')) return json(playbook);
      if (path.includes('/playbook/triggers/'))
        return json({
          text: '1 new among 2.',
          items: [
            { key: '7', fresh: true },
            { key: '6', fresh: false },
          ],
        });
      if (path.includes('/actions/')) return json({ ...detail.actions[0], state: 'done', result: 'posted 7' });
      if (path.endsWith('/archive')) return res.writeHead(204).end();
      if (path.endsWith('/messages')) return json({ seq: 1 }, 201);
      if (path.includes('/tasks/')) return json(detail.tasks[0]);
      return json(detail);
    });
  }
  async function cli(ctx: CliContext, ...args: string[]) {
    const { io, out, err } = terminal();
    const code = await runCli(['rooms', ...args], io, ctx);
    return { code, out: out.join(''), err: err.join('') };
  }
  it('says rooms are off, turns them on, and lists the rooms with what waits', async () => {
    const off = await rooms({});
    expect((await cli(off.ctx)).out).toContain('Rooms are off here');
    expect((await cli(off.ctx, '--json')).out).toBe('{"enabled":false,"rooms":[]}\n');
    expect((await cli(off.ctx, 'on')).out).toContain('Rooms are on');
    expect(off.asked.at(-1)).toMatchObject({
      method: 'PUT',
      path: '/api/settings/collaboration.rooms',
      authorization: `Bearer ${TOKEN}`,
      body: { value: true },
    });
    const on = await rooms();
    expect((await cli(on.ctx)).out).toBe(
      'a6f1d2c3  Review pull requests  (github.com/acme/pi-kit)  2 waiting for you\n',
    );
  });

  it('starts a room from a folder with a playbook, and needs a title', async () => {
    const { asked, ctx } = await rooms();
    expect((await cli(ctx, 'start', 'repo')).code).toBe(2);
    const started = await cli(ctx, 'start', 'repo', '--title', 'Review pull requests', '--playbook', 'pr-review');
    expect(started).toMatchObject({ code: 0, out: expect.stringContaining('pi-kit rooms say a6f1d2c3') });
    expect(asked.at(-1)).toMatchObject({
      method: 'POST',
      path: '/api/rooms',
      body: { projectFolder: resolve('repo'), title: 'Review pull requests', summary: '', playbook: 'pr-review' },
    });
  });

  it('finds a room by title or id and drills into its last run', async () => {
    const { ctx } = await rooms();
    const shown = await cli(ctx, 'show', 'review pull requests');
    expect(shown.code).toBe(0);
    expect(shown.out).toContain('Assisted, active; the lead is idle');
    expect(shown.out).toContain('Room folder: /data/rooms/a6f1d2c3');
    expect(shown.out).toContain('Playbook: pr-review (in the room’s folder); stages collect > [review] > verdict');
    expect(shown.out).toContain('Trigger prs: every 5m, open_prs');
    expect(shown.out).toContain('draft b1b2c3d4  comment: Post the review.');
    expect(shown.out).toContain('task c1d2e3f4  Add b (proposed)');
    expect(shown.out).toContain('question q1  the lead asks: Run gh pr list? (yes or no)');
    expect(shown.out).not.toContain('Done already.');
    expect(shown.out).toContain('#2  done     1m 5s    new items prs: 1 new: 7');
    const json = JSON.parse((await cli(ctx, 'show', 'a6f1', '--json')).out) as {
      waiting: unknown[];
      runs: unknown[];
    };
    expect(json.waiting).toHaveLength(3);
    expect(json.runs).toHaveLength(1);
    expect(await cli(ctx, 'show', 'nope')).toMatchObject({
      code: 1,
      err: expect.stringContaining('no room "nope"'),
    });
    expect((await cli(ctx, 'runs', 'a6f1')).out).toBe('#2  done     1m 5s    new items prs: 1 new: 7\n');
    const one = (await cli(ctx, 'runs', 'a6f1', '#2')).out;
    expect(one).toContain('  done      tool show  2s\n      $ gh pr view 7\n      PR 7: Fix the watcher\n      open\n');
    expect(one).toContain('  waiting   output comment\n      $ gh pr comment 7\n');
    expect(one).toContain('\nReviewed #7.\n');
    expect(await cli(ctx, 'runs', 'a6f1', '9')).toMatchObject({ code: 1 });
  });

  it('messages the lead, approves, answers, fires a trigger and archives', async () => {
    const { asked, ctx } = await rooms();
    await cli(ctx, 'say', 'a6f1', 'Review', '#7', 'now');
    expect(asked.at(-1)).toMatchObject({
      path: `/api/rooms/${ROOM}/messages`,
      body: { text: 'Review #7 now', route: 'lead' },
    });
    await cli(ctx, 'say', 'a6f1', 'Note', '--post');
    expect(asked.at(-1)?.body).toEqual({ text: 'Note', route: 'none' });

    expect((await cli(ctx, 'approve', 'a6f1', 'b1b2')).out).toBe('comment: done\nposted 7\n');
    expect(asked.at(-1)).toMatchObject({ path: `/api/rooms/${ROOM}/actions/${ACTION}`, body: { decision: 'approve' } });
    expect((await cli(ctx, 'discard', 'a6f1', 'c1d2')).out).toContain('Declined "Add b"');
    expect(asked.at(-1)?.path).toBe(`/api/rooms/${ROOM}/tasks/${TASK}/decline`);
    expect(await cli(ctx, 'approve', 'a6f1', 'dddd')).toMatchObject({ code: 1 });

    await cli(ctx, 'answer', 'a6f1', 'q1', 'yes');
    expect(asked.at(-1)).toMatchObject({
      path: `/api/rooms/${ROOM}/lead/answer`,
      body: { answers: [{ id: 'q1', confirmed: true }] },
    });

    expect((await cli(ctx, 'fire', 'a6f1', 'prs', '--dry')).out).toBe('1 new among 2.\n  new   7\n  seen  6\n');
    expect(asked.at(-1)).toMatchObject({ path: `/api/rooms/${ROOM}/playbook/triggers/prs`, body: { dry: true } });

    await cli(ctx, 'pause', 'a6f1');
    expect(asked.at(-1)).toMatchObject({ method: 'PATCH', body: { paused: true } });
    await cli(ctx, 'playbook', 'a6f1', 'none');
    expect(asked.at(-1)?.body).toEqual({ playbook: null });
    await cli(ctx, 'archive', 'a6f1', '--stop');
    expect(asked.at(-1)).toMatchObject({ path: `/api/rooms/${ROOM}/archive`, body: { stopTasks: true } });
  });

  it('follows a room: who said what, what is being written, the lead’s state and each run', async () => {
    const { ctx } = await rooms();
    expect((await cli(ctx, 'watch', 'a6f1')).out).toBe(
      [
        '    the lead is working',
        '[owner] Go.',
        '[security] Fine.',
        '    run #2  done     1m 5s    new items prs: 1 new: 7',
        '    lead uses room_call',
        '[lead] Two wait on you.',
        '[lead] And one more thing.',
        '    the lead is idle',
        '',
      ].join('\n'),
    );
  });

  it('explains itself on a command it does not know, and needs the service', async () => {
    const { ctx } = await rooms();
    expect(await cli(ctx, 'destroy', 'a6f1')).toMatchObject({
      code: 2,
      err: expect.stringContaining('unknown command "rooms destroy"'),
    });
    expect(await cli(ctx, 'show')).toMatchObject({ code: 2 });
    expect(await cli(ctx, 'start', 'repo', '--title')).toMatchObject({
      code: 2,
      err: expect.stringContaining('--title needs a value'),
    });
    expect(await cli(context(undefined), 'on')).toMatchObject({
      code: 1,
      err: expect.stringContaining('the service is not running here'),
    });
  });
});
