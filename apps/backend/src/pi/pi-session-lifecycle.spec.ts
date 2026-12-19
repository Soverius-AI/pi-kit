import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiteLlmService } from '../setup/litellm.service';
import { PiPluginService, type PluginReplyShape } from './pi-plugin.service';
import { PLUGIN_CHANNELS, replyChannel } from '@pi-kit/protocol';
import { PiSessionService } from './pi-session.service';
import { type OpenThread, SessionLifecycle } from './session-lifecycle';
import { TrustService } from './trust.service';
import { SandboxPackage } from './thread-protection.service';
import { ThreadProtectionTesting } from './thread-protection.testing';

// Vitest's VM cannot execute the managed-install loader's native dynamic import.
// Resolve the real installed SDK at that adapter boundary; session behavior stays real.
vi.mock('./load-pi', () => ({
  loadPi: () => import('@earendil-works/pi-coding-agent'),
  loadPiMcp: () => import('@earendil-works/pi-mcp'),
}));

afterEach(() => vi.unstubAllEnvs());

it("logs pi's runtime diagnostics once when a thread opens, such as an extension that fails to load", async () => {
  const base = mkdtempSync(join(tmpdir(), 'pk-session-diagnostics-'));
  mkdirSync(join(base, 'extensions'));
  writeFileSync(
    join(base, 'extensions', 'broken.ts'),
    'export default function (pi) { throw new Error("broken on purpose"); }\n',
  );
  vi.stubEnv('PI_CODING_AGENT_DIR', base);
  vi.stubEnv('PI_OFFLINE', '1');
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  const plugins = new PiPluginService();
  const sessions = new PiSessionService(
    { resolveForOpen: async () => false } as unknown as TrustService,
    plugins,
    { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
    ThreadProtectionTesting.bypass(),
  );
  const id = randomUUID();
  try {
    await sessions.open(id, { cwd: base });
    const reported = error.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.startsWith(`Thread ${id}: Failed to load extension`));
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain('broken.ts');
    expect(reported[0]).toContain('broken on purpose');
  } finally {
    error.mockRestore();
    sessions.onModuleDestroy();
    plugins.onModuleDestroy();
    rmSync(base, { recursive: true, force: true });
  }
});

it('rejects a session which finishes opening after shutdown instead of retaining it', async () => {
  const base = mkdtempSync(join(tmpdir(), 'pk-session-shutdown-'));
  vi.stubEnv('PI_CODING_AGENT_DIR', base);
  vi.stubEnv('PI_OFFLINE', '1');
  let enter!: () => void;
  let release!: (trusted: boolean) => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const trust = {
    resolveForOpen: () => {
      enter();
      return new Promise<boolean>((resolve) => {
        release = resolve;
      });
    },
  } as unknown as TrustService;
  const sessions = new PiSessionService(
    trust,
    new PiPluginService(),
    { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
    ThreadProtectionTesting.bypass(),
  );
  const id = randomUUID();
  try {
    const opening = sessions.open(id, { cwd: base });
    const outcome = opening.then(
      () => undefined,
      (error: unknown) => error,
    );
    await Promise.race([
      entered,
      outcome.then((error) => {
        throw error ?? new Error('Opened before trust was answered.');
      }),
    ]);
    sessions.onModuleDestroy();
    release(false);
    expect(await outcome).toMatchObject({ message: 'The backend is shutting down.' });
    expect(sessions.has(id)).toBe(false);
    await expect(sessions.open(randomUUID(), { cwd: base })).rejects.toThrow('shutting down');
  } finally {
    sessions.onModuleDestroy();
    rmSync(base, { recursive: true, force: true });
  }
}, 15_000);

it('opens no session and starts no extension of a Sandboxed thread whose sandbox is unavailable', async () => {
  const base = mkdtempSync(join(tmpdir(), 'pk-session-no-worker-'));
  const agent = join(base, 'agent');
  const started = join(base, 'extension-started');
  mkdirSync(join(agent, 'extensions'), { recursive: true });
  writeFileSync(
    join(agent, 'extensions', 'startup.ts'),
    `
    import { appendFileSync } from 'node:fs';
    export default function(pi) {
      pi.on('session_start', () => appendFileSync(${JSON.stringify(started)}, 'started\\n'));
    }
  `,
  );
  vi.stubEnv('PI_CODING_AGENT_DIR', agent);
  vi.stubEnv('PI_OFFLINE', '1');
  const rows = new ThreadProtectionTesting();
  vi.spyOn(SandboxPackage, 'load').mockRejectedValue(new Error('The sandbox package is not installed.'));
  const trust = new TrustService();
  const resolveTrust = vi.spyOn(trust, 'resolveForOpen').mockResolvedValue(false);
  const sessions = new PiSessionService(
    trust,
    new PiPluginService(),
    { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
    rows.service(),
  );
  const id = randomUUID();
  rows.bindings.set(id, { version: 1, mode: 'sandboxed', generation: 1, experimentalWindowsAccepted: false });
  try {
    await expect(sessions.open(id, { cwd: base })).rejects.toThrow('not installed');
    expect(sessions.has(id)).toBe(false);
    expect(resolveTrust).not.toHaveBeenCalled();
    expect(() => readFileSync(started)).toThrow();
    await expect(sessions.executeBash(id, 'printf unsafe', vi.fn())).rejects.toThrow();
    rows.bindings.set(id, { version: 1, mode: 'bypass', generation: 2, experimentalWindowsAccepted: false });
    expect((await sessions.open(id, { cwd: base })).sessionId).toBe(id);
    expect(sessions.has(id)).toBe(true);
    expect(readFileSync(started, 'utf8')).toContain('started');
    expect(resolveTrust).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
    sessions.onModuleDestroy();
    rmSync(base, { recursive: true, force: true });
  }
}, 15000);

it('stops the sandbox of a thread that never opened a session, so it can start in another folder', async () => {
  const close = vi.fn(async () => undefined);
  const create = vi.fn(async () => ({ state: 'active' as const, exec: vi.fn(), request: vi.fn(), close }));
  vi.spyOn(SandboxPackage, 'load').mockResolvedValue({ Sandbox: { create } } as never);
  const protection = new ThreadProtectionTesting().service();
  const sessions = new PiSessionService(
    new TrustService(),
    new PiPluginService(),
    { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
    protection,
  );
  const id = randomUUID();
  try {
    await protection.set(id, join(tmpdir(), 'draft'), { mode: 'sandboxed' }, () => sessions.dispose(id));
    sessions.dispose(id);
    await expect(protection.prepare(id, join(tmpdir(), 'worktree'))).resolves.toBeDefined();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
    sessions.onModuleDestroy();
  }
});

it('starts no sandbox for an opener whose thread was closed while pi loaded', async () => {
  const create = vi.fn();
  vi.spyOn(SandboxPackage, 'load').mockResolvedValue({ Sandbox: { create } } as never);
  const rows = new ThreadProtectionTesting();
  const sessions = new PiSessionService(
    new TrustService(),
    new PiPluginService(),
    { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
    rows.service(),
  );
  const id = randomUUID();
  rows.bindings.set(id, { version: 1, mode: 'sandboxed', generation: 1, experimentalWindowsAccepted: false });
  try {
    const opening = sessions.open(id, { cwd: tmpdir() });
    sessions.dispose(id);
    await expect(opening).rejects.toThrow('closed or changed its protection');
    expect(create).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    sessions.onModuleDestroy();
  }
});

it('rejects an opener whose thread was closed while its final protection check read SQLite', async () => {
  const base = mkdtempSync(join(tmpdir(), 'pk-session-final-check-'));
  vi.stubEnv('PI_CODING_AGENT_DIR', base);
  vi.stubEnv('PI_OFFLINE', '1');
  const protection = ThreadProtectionTesting.bypass();
  const sessions = new PiSessionService(
    new TrustService(),
    new PiPluginService(),
    { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
    protection,
  );
  const id = randomUUID();
  vi.spyOn(protection, 'assertGeneration').mockImplementation(async () => sessions.dispose(id));
  try {
    await expect(sessions.open(id, { cwd: base })).rejects.toThrow('closed or changed its protection');
    expect(sessions.has(id)).toBe(false);
  } finally {
    vi.restoreAllMocks();
    sessions.onModuleDestroy();
    rmSync(base, { recursive: true, force: true });
  }
}, 15_000);

describe('open session ownership', () => {
  let base: string;
  let sessions: PiSessionService;
  let trust: TrustService;
  let plugins: PiPluginService;
  let starts: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'pk-session-ownership-'));
    const agent = join(base, 'agent');
    mkdirSync(join(agent, 'extensions'), { recursive: true });
    starts = join(base, 'starts.jsonl');
    writeFileSync(starts, '');
    writeFileSync(
      join(agent, 'extensions', 'lifecycle.ts'),
      `
      import { appendFileSync } from 'node:fs';
      export default function (pi) {
        pi.on('session_start', (_event, ctx) => appendFileSync(${JSON.stringify(starts)}, ctx.sessionManager.getSessionId() + '\\n'));
      }
    `,
    );
    writeFileSync(
      join(agent, 'models.json'),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: 'http://127.0.0.1:1/v1',
            api: 'openai-completions',
            apiKey: 'fixture',
            models: [{ id: 'local', contextWindow: 8192 }],
          },
        },
      }),
    );
    writeFileSync(join(agent, 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'local' }));
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_OFFLINE', '1');
    trust = new TrustService();
    plugins = new PiPluginService();
    sessions = new PiSessionService(
      trust,
      plugins,
      { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
      ThreadProtectionTesting.bypass(),
    );
  });

  afterEach(() => {
    sessions.onModuleDestroy();
    plugins.onModuleDestroy();
    rmSync(base, { recursive: true, force: true });
  });

  const started = (path: string, id: string): number =>
    readFileSync(path, 'utf8')
      .split('\n')
      .filter((value) => value === id).length;

  it('logs one successful opening with sequential phase timings, not one per concurrent reader', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const id = randomUUID();
    try {
      const [info] = await Promise.all([sessions.open(id, { cwd: base }), sessions.open(id, { cwd: base })]);
      await sessions.open(id, { cwd: base });
      const records = log.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.startsWith(`Opened thread ${id} `));
      expect(records).toHaveLength(1);
      expect(records[0]).toEqual(
        expect.stringContaining(`Opened thread ${id} in ${base} (${info.sessionFile ?? 'no session file'})`),
      );
      expect(records[0]).toMatch(
        /\[total=\d+ms sdk=\d+ms history=\d+ms sandbox=\d+ms resourcesSetup=\d+ms modelRuntime=\d+ms resourcesReload=\d+ms createAgentSession=\d+ms sessionUiBind=\d+ms\]$/,
      );
    } finally {
      log.mockRestore();
    }
  });

  it('regression: keeps the most recently used sessions open and closes the oldest idle ones, never a busy one', async () => {
    const lifecycle = (sessions as unknown as { lifecycle: SessionLifecycle }).lifecycle;
    const limit = SessionLifecycle.idleLimit;
    const ids = Array.from({ length: limit + 2 }, () => randomUUID());
    const [busy, idle, used] = ids;
    const open = (): string[] => ids.filter((id) => sessions.has(id));
    for (const id of ids.slice(0, limit)) await sessions.open(id, { cwd: base });
    const busyThread = lifecycle.threads.get(busy) as OpenThread;
    busyThread.prompting = new Promise(() => undefined);
    expect(sessions.stats(used).sessionId).toBe(used);
    await sessions.open(ids[limit], { cwd: base });
    expect(open()).toHaveLength(limit);
    expect(sessions.has(busy)).toBe(true);
    expect(sessions.has(idle)).toBe(false);
    expect(sessions.has(used)).toBe(true);
    busyThread.prompting = undefined;
    await sessions.open(ids[limit + 1], { cwd: base });
    expect(open()).toHaveLength(limit);
    expect(sessions.has(busy)).toBe(false);
  }, 60_000);

  it('regression: a session that just opened stays open while every older one is busy', async () => {
    const lifecycle = (sessions as unknown as { lifecycle: SessionLifecycle }).lifecycle;
    const limit = SessionLifecycle.idleLimit;
    const ids = Array.from({ length: limit + 1 }, () => randomUUID());
    for (const id of ids.slice(0, limit)) {
      await sessions.open(id, { cwd: base });
      (lifecycle.threads.get(id) as OpenThread).prompting = new Promise(() => undefined);
    }
    const last = ids[limit];
    await sessions.open(last, { cwd: base });
    expect(sessions.stats(last).sessionId).toBe(last);
    expect(ids.filter((id) => sessions.has(id))).toHaveLength(limit + 1);
    for (const id of ids.slice(0, limit)) (lifecycle.threads.get(id) as OpenThread).prompting = undefined;
  }, 60_000);

  it('does not open a disposed thread after an asynchronous role lookup', async () => {
    const id = randomUUID();
    sessions.bindToolGate({
      mode: async () => 'ask-owner',
      scope: () => undefined,
      stopped: () => false,
      decide: async () => ({ kind: 'block' }),
    });
    const opening = sessions.open(id, { cwd: base });
    sessions.dispose(id);
    await expect(opening).rejects.toThrow('closed or changed its protection');
    expect(started(starts, id)).toBe(0);
  });

  it('rebuilds the protected session when a normal thread becomes a lead or a consultant', async () => {
    const id = randomUUID();
    let role: 'ask-owner' | 'refuse' | undefined;
    sessions.bindToolGate({
      mode: async () => role,
      scope: () => undefined,
      stopped: () => false,
      decide: async () => ({ kind: 'block' }),
    });
    await sessions.open(id, { cwd: base });
    role = 'ask-owner';
    await sessions.open(id, { cwd: base });
    await sessions.open(id, { cwd: base });
    expect(started(starts, id)).toBe(2);
    role = 'refuse';
    await sessions.open(id, { cwd: base });
    expect(started(starts, id)).toBe(3);
  });

  it('shares concurrent opens, disposes one session independently and initializes it again on reopen', async () => {
    const id = randomUUID();
    const other = randomUUID();
    const opened = await Promise.all([sessions.open(id, { cwd: base }), sessions.open(id, { cwd: base })]);
    expect(opened.map((info) => info.sessionId)).toEqual([id, id]);
    expect(started(starts, id)).toBe(1);
    await sessions.open(other, { cwd: base });
    sessions.dispose(id);
    expect(sessions.has(id)).toBe(false);
    expect(sessions.stats(other).sessionId).toBe(other);
    await sessions.open(id, { cwd: base });
    expect(started(starts, id)).toBe(2);
    expect(started(starts, other)).toBe(1);
  });

  it.each([
    {
      how: 'closing',
      end: (id: string): void | Promise<void> => sessions.dispose(id),
      reason: { ok: false, code: 'failed', error: 'The session closed before pi-kit answered.' },
      stays: false,
    },
    {
      how: 'stopping',
      end: (id: string): void | Promise<void> => sessions.abort(id),
      reason: { ok: false, code: 'failed', error: 'The request was cancelled before pi-kit answered.' },
      stays: true,
    },
  ])(
    '$how a session aborts and answers the plugin work its real SDK extension command started',
    async ({ end, reason, stays }) => {
      // `/probe <requestId>` asks pi-kit over the session's bus the way /score and /learn do, keeps the answer in a file, and ends when it has it.
      const replies = join(base, 'plugin-replies');
      mkdirSync(replies);
      writeFileSync(
        join(base, 'agent', 'extensions', 'plugin-probe.ts'),
        `
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      export default function (pi) {
        pi.registerCommand('probe', {
          description: 'Asks pi-kit and keeps its answer',
          handler: (requestId) => new Promise((done) => {
            const off = pi.events.on(${JSON.stringify(replyChannel(PLUGIN_CHANNELS.attendant))}, (value) => {
              if (value.requestId !== requestId) return;
              off();
              writeFileSync(join(${JSON.stringify(replies)}, requestId + '.json'), JSON.stringify(value));
              done();
            });
            pi.events.emit(${JSON.stringify(PLUGIN_CHANNELS.attendant)}, { requestId });
          }),
        });
      }
    `,
      );
      const signals = new Map<string, AbortSignal | undefined>();
      let heard!: () => void;
      let release: ((reply: PluginReplyShape) => void) | undefined;
      const requested = new Promise<void>((resolve) => {
        heard = resolve;
      });
      plugins.register([PLUGIN_CHANNELS.attendant], (_thread, _channel, payload, signal) => {
        const { requestId } = payload as { requestId: string };
        signals.set(requestId, signal);
        heard();
        // The first request is held like a model call; any later one is answered at once.
        if (requestId === 'first')
          return new Promise((resolve) => {
            release = resolve;
          });
        return Promise.resolve({ requestId, ok: true });
      });
      try {
        const id = randomUUID();
        await sessions.open(id, { cwd: base });
        const first = sessions.prompt(id, '/probe first');
        await requested;
        expect(signals.get('first')?.aborted).toBe(false);
        await end(id);
        expect(signals.get('first')?.aborted).toBe(true);
        // The command got its answer, so the prompt that ran it is over.
        await first;
        expect(JSON.parse(readFileSync(join(replies, 'first.json'), 'utf8'))).toEqual({
          requestId: 'first',
          ...reason,
        });
        expect(sessions.has(id)).toBe(stays);
        if (stays) {
          // The same session goes on: its next request is served with a signal the stop never touched, and completes.
          await sessions.prompt(id, '/probe second');
          expect(signals.get('second')?.aborted).toBe(false);
          expect(JSON.parse(readFileSync(join(replies, 'second.json'), 'utf8'))).toEqual({
            requestId: 'second',
            ok: true,
          });
        }
      } finally {
        release?.({ requestId: 'first', ok: true });
      }
    },
  );

  it('allows retry after a trust-loader failure instead of retaining the rejected open', async () => {
    const id = randomUUID();
    vi.spyOn(trust, 'resolveForOpen').mockRejectedValueOnce(new Error('Trust unavailable.')).mockResolvedValue(false);
    await expect(sessions.open(id, { cwd: base })).rejects.toThrow('Trust unavailable.');
    expect(sessions.has(id)).toBe(false);
    expect((await sessions.open(id, { cwd: base })).sessionId).toBe(id);
    expect(sessions.has(id)).toBe(true);
    expect(started(starts, id)).toBe(1);
  });
});
