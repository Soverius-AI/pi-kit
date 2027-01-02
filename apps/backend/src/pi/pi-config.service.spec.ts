import { mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoginEvent } from '@pi-kit/protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileSecretStore, NoSecretStore, type SecretStore } from '@pi-kit/secret-store';
import { PiConfigService, plainError } from './pi-config.service';
import { SecretsService } from '../secrets/secrets.service';
import type { PiSessionService } from './pi-session.service';

// The backend loads pi through a native `import()` that a test runner's sandbox does not offer; the test loads the same package its own way.
vi.mock('./load-pi', () => ({ loadPi: () => import('@earendil-works/pi-coding-agent') }));

const scratch = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'pk-config-')));
const service = (): PiConfigService => new PiConfigService({} as PiSessionService);

describe('provider status', () => {
  const agent = scratch();
  beforeAll(() => {
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_OFFLINE', '1');
    vi.stubEnv('OPENROUTER_API_KEY', undefined);
    writeFileSync(
      join(agent, 'auth.json'),
      JSON.stringify({
        openrouter: { type: 'api_key', key: 'sk-or-v1-0123456789abcdef0123456789abcdefa1b2' },
        anthropic: { type: 'api_key', key: '!security find-generic-password -s pi-kit -a anthropic -w' },
        openai: { type: 'api_key', key: '!op read op://vault/openai/key' },
      }),
      { mode: 0o600 },
    );
    writeFileSync(
      join(agent, 'models.json'),
      JSON.stringify({
        providers: {
          'llama-swap': {
            baseUrl: 'http://127.0.0.1:8080/v1',
            api: 'openai-completions',
            apiKey: 'local',
            models: [{ id: 'gemma-4-26b' }, { id: 'llama3.2' }],
          },
        },
      }),
    );
  });
  afterAll(() => vi.unstubAllEnvs());

  it('shows safe credential summaries and only the supported sign-in methods', async () => {
    const overview = await service().overview(agent);
    const byId = new Map(overview.providers.map((p) => [p.id, p]));
    expect(byId.get('openrouter')?.credential).toEqual({ type: 'api_key', store: 'auth.json', lastFour: 'a1b2' });
    expect(byId.get('anthropic')?.credential).toEqual({ type: 'api_key', store: 'keychain' });
    expect(byId.get('openai')?.credential).toEqual({ type: 'api_key', store: 'command' });
    expect(JSON.stringify(overview)).not.toContain('0123456789abcdef');
    expect(JSON.stringify(overview)).not.toContain('op://vault');
    const anthropic = byId.get('anthropic');
    expect(anthropic?.methods).toEqual(['api_key']);
    expect(anthropic?.subscription).toBeUndefined();
    expect(byId.has('openai-codex')).toBe(false);
    const ultra = byId.get('google-ai-ultra');
    expect(ultra).toMatchObject({ name: 'Google AI Ultra plan', methods: ['oauth'], subscription: true });
    await expect(service().startLogin('openai-codex', 'oauth')).rejects.toThrow();
    await expect(service().startLogin('anthropic', 'oauth')).rejects.toThrow('paid Claude Console API key');
  });

  it('regression: the provider list and the model list each refresh availability once', async () => {
    const pi = await import('@earendil-works/pi-coding-agent');
    const refresh = vi.spyOn(pi.ModelRuntime.prototype, 'getAvailable');
    try {
      const providers = await service().providerList();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(providers.find((p) => p.id === 'openrouter')?.credential?.lastFour).toBe('a1b2');
      refresh.mockClear();
      const models = await service().modelList();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(models.map((m) => m.id)).toEqual(expect.arrayContaining(['gemma-4-26b', 'llama3.2']));
    } finally {
      refresh.mockRestore();
    }
  });

  it('counts a provider with a usable model: the keyed local server from models.json, and every provider that has a stored credential', async () => {
    const usable = await service().usableProviders();
    const local = usable.find((p) => p.id === 'llama-swap');
    expect(local).toMatchObject({ models: 2 });
    expect(usable.find((p) => p.id === 'openrouter')?.models).toBeGreaterThan(0);
    // pi counts a provider as usable from its stored credential; a bare catalog entry without one is not.
    expect(usable.find((p) => p.id === 'groq')).toBeUndefined();
  });

  it('reports no usable provider for an empty agent folder', async () => {
    const empty = scratch();
    process.env['PI_CODING_AGENT_DIR'] = empty;
    try {
      expect(await service().usableProviders()).toEqual([]);
    } finally {
      process.env['PI_CODING_AGENT_DIR'] = agent;
    }
  });
});

describe('sign-in with a test OAuth provider', () => {
  const agent = scratch();
  const base = 'https://auth.example';
  beforeEach(() => {
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_OFFLINE', '1');
    writeFileSync(join(agent, 'auth.json'), '{}', { mode: 0o600 });
  });
  afterEach(() => vi.unstubAllEnvs());

  /** A runtime on the scratch agent folder with one extra provider whose OAuth is the flow under test. */
  async function runtimeWith(flow: 'device' | 'code') {
    const pi = await import('@earendil-works/pi-coding-agent');
    const runtime = await pi.ModelRuntime.create({
      authPath: join(agent, 'auth.json'),
      modelsPath: null,
      refreshOnCreate: false,
    });
    runtime.registerProvider('mock-sso', {
      name: 'Mock SSO',
      baseUrl: 'http://127.0.0.1:9/v1',
      api: 'openai-completions',
      models: [
        {
          id: 'mock-1',
          name: 'Mock 1',
          input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          reasoning: false,
          contextWindow: 8000,
          maxTokens: 1000,
        },
      ],
      oauth: {
        name: 'Mock SSO',
        async login(callbacks) {
          if (flow === 'device') {
            callbacks.onDeviceCode({ userCode: 'WDJB-MJHT', verificationUri: base + '/activate' });
            callbacks.onProgress?.('Waiting for approval');
            return { access: 'at-device', refresh: 'rt-device', expires: Date.now() + 3600000 };
          }
          // The browser cannot reach this machine (headless): the user pastes the code the provider showed.
          callbacks.onAuth({
            url: `${base}/authorize?state=abc`,
            instructions: 'Open this page, sign in and paste the code it shows.',
          });
          const pasted = await callbacks.onPrompt({ message: 'Paste the authorization code' });
          if (pasted !== 'pasted-code-42') throw new Error('The provider refused the code (invalid_grant).');
          return { access: 'at-code', refresh: 'rt-code', expires: Date.now() + 3600000 };
        },
        async refreshToken(c) {
          return c;
        },
        getApiKey: (c) => c.access,
      },
    });
    return runtime;
  }

  const eventsOf = (run: { events: LoginEvent[] }, type: LoginEvent['type']) =>
    run.events.filter((e) => e.type === type);
  const finished = (run: { done: boolean }) => vi.waitFor(() => expect(run.done).toBe(true), { timeout: 5000 });

  it('reports the device code and progress, then stores private credentials and completes once', async () => {
    const signedIn = vi.fn();
    const run = await service().startLogin('mock-sso', 'oauth', signedIn, await runtimeWith('device'));
    await finished(run);
    expect(eventsOf(run, 'device_code')).toEqual([
      { type: 'device_code', userCode: 'WDJB-MJHT', verificationUri: `${base}/activate` },
    ]);
    expect(run.events.at(-1)).toEqual({ type: 'done' });
    expect(eventsOf(run, 'progress')).toContainEqual({ type: 'progress', message: 'Waiting for approval' });
    expect(signedIn).toHaveBeenCalledOnce();
    const auth = JSON.parse(readFileSync(join(agent, 'auth.json'), 'utf8'));
    expect(auth['mock-sso']).toMatchObject({ type: 'oauth', access: 'at-device', refresh: 'rt-device' });
    expect(statSync(join(agent, 'auth.json')).mode & 0o777).toBe(0o600);
    // The stream never carries a token.
    expect(JSON.stringify(run.events)).not.toContain('at-device');
  });

  async function promptForCode() {
    const run = await service().startLogin('mock-sso', 'oauth', undefined, await runtimeWith('code'));
    await vi.waitFor(() => expect(eventsOf(run, 'prompt')).toHaveLength(1), { timeout: 5000 });
    const prompt = eventsOf(run, 'prompt')[0] as Extract<LoginEvent, { type: 'prompt' }>;
    return { run, prompt };
  }

  it('offers the sign-in page and exchanges the pasted code only once', async () => {
    const { run, prompt } = await promptForCode();
    expect(eventsOf(run, 'auth_url')).toEqual([
      {
        type: 'auth_url',
        url: `${base}/authorize?state=abc`,
        instructions: 'Open this page, sign in and paste the code it shows.',
      },
    ]);
    expect(run.answer(prompt.promptId, 'pasted-code-42')).toBe(true);
    expect(run.answer(prompt.promptId, 'again')).toBe(false);
    await finished(run);
    expect(run.events.at(-1)).toEqual({ type: 'done' });
    expect(eventsOf(run, 'prompt_end')).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(agent, 'auth.json'), 'utf8'))['mock-sso']).toMatchObject({ access: 'at-code' });
  });

  it.each([
    ['refused', expect.stringContaining('invalid_grant')],
    ['cancelled', 'Sign-in cancelled.'],
  ])('reports a %s code exchange without storing credentials', async (outcome, message) => {
    const { run, prompt } = await promptForCode();
    if (outcome === 'cancelled') run.cancel();
    else run.answer(prompt.promptId, 'wrong');
    await finished(run);
    expect(run.events.at(-1)).toEqual({ type: 'error', message });
    expect(JSON.parse(readFileSync(join(agent, 'auth.json'), 'utf8'))).toEqual({});
  });
});

describe('provider errors as sentences', () => {
  it('turns an HTTP error body into its status and message, and cuts anything else short', () => {
    expect(
      plainError(
        '401 {"type":"error","error":{"type":"authentication_error","message":"User not found.","error_type":"x"}}',
      ),
    ).toBe('401: User not found.');
    expect(plainError('{"error":{"message":"Rate \\"limit\\" hit"}}')).toBe('Rate "limit" hit');
    expect(plainError('fetch failed')).toBe('fetch failed');
    expect(plainError('x'.repeat(500))).toHaveLength(300);
  });
});

describe('an API key through the sign-in, with a credential store', () => {
  const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef7e57';
  function world(store: SecretStore = new FileSecretStore(join(scratch(), 'secrets.json'))) {
    const agent = scratch();
    const cli = join(scratch(), 'pi-kit-secret.cjs');
    writeFileSync(cli, '// bundle\n');
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_KIT_SECRET_CLI', cli);
    vi.stubEnv('PI_OFFLINE', '1');
    vi.stubEnv('PATH', process.env['PATH']);
    writeFileSync(join(agent, 'auth.json'), '{}', { mode: 0o600 });
    const settings = new Map<string, unknown>();
    const secrets = new SecretsService(store, { dataDir: scratch() }, {
      getSetting: (k: string) => settings.get(k),
      setSetting: (k: string, v: unknown) => void settings.set(k, v),
    } as never);
    // Keep SDK resolver execution inside this fixture, even when a machine helper is on PATH.
    secrets.ensureLauncher();
    return { store, agent, service: new PiConfigService({} as PiSessionService, secrets), secrets };
  }
  afterEach(() => vi.unstubAllEnvs());

  async function signInWithKey(service: PiConfigService, key: string) {
    const run = await service.startLogin('openrouter', 'api_key');
    await vi.waitFor(() => expect(run.events.some((e) => e.type === 'prompt')).toBe(true), { timeout: 5000 });
    const prompt = run.events.find((e) => e.type === 'prompt') as Extract<LoginEvent, { type: 'prompt' }>;
    expect(prompt.kind).toBe('secret');
    run.answer(prompt.promptId, key);
    await vi.waitFor(() => expect(run.done).toBe(true), { timeout: 5000 });
    return run;
  }

  it('stores only a reference in auth.json and clears both the reference and key at logout', async () => {
    const { agent, service, store } = world();
    const run = await signInWithKey(service, KEY);
    expect(run.events.at(-1)).toEqual({ type: 'done' });
    const authText = readFileSync(join(agent, 'auth.json'), 'utf8');
    expect(JSON.parse(authText).openrouter).toEqual({ type: 'api_key', key: '!pi-kit-secret get openrouter' });
    expect(authText).not.toContain(KEY.slice(8));
    expect(statSync(join(agent, 'auth.json')).mode & 0o777).toBe(0o600);
    expect(store.get('openrouter')).toBe(KEY);
    // Nothing the sign-in said to the page carries the key.
    expect(JSON.stringify(run.events)).not.toContain(KEY.slice(8));

    const overview = await service.overview(agent);
    const provider = overview.providers.find((p) => p.id === 'openrouter');
    expect(provider?.credential).toEqual({ type: 'api_key', store: 'keychain' });
    expect(JSON.stringify(overview)).not.toContain(KEY.slice(8));
    await service.logout('openrouter');
    expect(JSON.parse(readFileSync(join(agent, 'auth.json'), 'utf8')).openrouter).toBeUndefined();
    expect(store.get('openrouter')).toBeUndefined();
  });

  it('repeated Settings overviews never read the credential store', async () => {
    const { agent, store, service } = world();
    writeFileSync(
      join(agent, 'auth.json'),
      JSON.stringify({
        openrouter: { type: 'api_key', key: '!pi-kit-secret get openrouter' },
        anthropic: { type: 'api_key', key: '!security find-generic-password -s pi-kit -a anthropic -w' },
      }),
      { mode: 0o600 },
    );
    const read = vi.spyOn(store, 'get').mockImplementation(() => {
      throw new Error('Settings must not read credentials');
    });
    try {
      for (let refresh = 0; refresh < 2; refresh++) {
        const overview = await service.overview(agent);
        for (const id of ['openrouter', 'anthropic']) {
          expect(overview.providers.find((p) => p.id === id)?.credential).toEqual({
            type: 'api_key',
            store: 'keychain',
          });
        }
      }
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it('removes a LiteLLM connection and its models.json secret while preserving other providers', async () => {
    const { agent, store, service } = world();
    store.set('litellm', KEY);
    store.set('openrouter', 'keep-me');
    const other = { baseUrl: 'http://localhost:9999/v1', apiKey: 'local', models: [{ id: 'keep' }] };
    writeFileSync(
      join(agent, 'models.json'),
      JSON.stringify({
        $schema: 'keep-schema',
        providers: {
          litellm: {
            api: 'openai-completions',
            baseUrl: 'http://localhost:4000/v1',
            apiKey: '!pi-kit-secret get litellm',
            models: [{ id: 'remove' }],
          },
          other,
        },
      }),
      { mode: 0o600 },
    );
    await service.removeProvider('litellm');
    expect(JSON.parse(readFileSync(join(agent, 'models.json'), 'utf8'))).toEqual({
      $schema: 'keep-schema',
      providers: { other },
    });
    expect(store.get('litellm')).toBeUndefined();
    expect(store.get('openrouter')).toBe('keep-me');
    await service.removeProvider('litellm'); // repeated removal is harmless
  });

  it('does not move plaintext keys into the store while credential storage is disabled', async () => {
    const { agent, store, service, secrets } = world();
    await secrets.setCredentialStorage(false);
    writeFileSync(join(agent, 'auth.json'), JSON.stringify({ openrouter: { type: 'api_key', key: KEY } }));
    await expect(service.moveKeys()).rejects.toThrow(/disabled/);
    expect(store.get('openrouter')).toBeUndefined();
    expect(JSON.parse(readFileSync(join(agent, 'auth.json'), 'utf8')).openrouter.key).toBe(KEY);
  });

  it('refuses malformed models.json without removing credentials', async () => {
    const { agent, store, service } = world();
    store.set('litellm', KEY);
    writeFileSync(join(agent, 'models.json'), '{broken');
    await expect(service.removeProvider('litellm')).rejects.toThrow();
    expect(readFileSync(join(agent, 'models.json'), 'utf8')).toBe('{broken');
    expect(store.get('litellm')).toBe(KEY);
  });

  it('explains plaintext storage and refuses key migration when no credential store exists', async () => {
    const { agent, service } = world(new NoSecretStore());
    const run = await signInWithKey(service, KEY);
    expect(JSON.parse(readFileSync(join(agent, 'auth.json'), 'utf8')).openrouter).toEqual({
      type: 'api_key',
      key: KEY,
    });
    expect(run.events.find((e) => e.type === 'info')).toMatchObject({
      message: expect.stringContaining('plain-text key'),
    });
    expect(JSON.stringify(run.events)).not.toContain(KEY.slice(8));
    const provider = (await service.overview(agent)).providers.find((p) => p.id === 'openrouter');
    expect(provider?.credential).toEqual({ type: 'api_key', store: 'auth.json', lastFour: '7e57' });
    await expect(service.moveKeys()).rejects.toThrow(/no credential store/);
    expect(JSON.parse(readFileSync(join(agent, 'auth.json'), 'utf8')).openrouter.key).toBe(KEY);
  });

  it('"Move my existing keys" moves each literal key into the store and rewrites its entry; a key that cannot be stored stays as it was', async () => {
    const { agent, store, service } = world();
    writeFileSync(
      join(agent, 'auth.json'),
      JSON.stringify({
        openrouter: { type: 'api_key', key: KEY },
        groq: { type: 'api_key', key: 'gsk_abcdefghijklmnopqrstuvwx' },
        anthropic: { type: 'api_key', key: '!op read op://vault/anthropic/key' },
        'cloudflare-workers-ai': { type: 'api_key', key: 'cf-abcdefghijkl', env: { CLOUDFLARE_ACCOUNT_ID: 'x' } },
      }),
      { mode: 0o600 },
    );
    const result = await service.moveKeys();
    expect(result).toEqual({ moved: ['groq', 'openrouter'], failed: [] });
    const auth = JSON.parse(readFileSync(join(agent, 'auth.json'), 'utf8'));
    expect(auth.openrouter).toEqual({ type: 'api_key', key: '!pi-kit-secret get openrouter' });
    expect(auth.groq).toEqual({ type: 'api_key', key: '!pi-kit-secret get groq' });
    expect(auth.anthropic.key).toBe('!op read op://vault/anthropic/key');
    expect(auth['cloudflare-workers-ai'].key).toBe('cf-abcdefghijkl');
    expect(store.get('openrouter')).toBe(KEY);
    expect(store.get('groq')).toBe('gsk_abcdefghijklmnopqrstuvwx');
    // Moving again finds nothing to move.
    expect(await service.moveKeys()).toEqual({ moved: [], failed: [] });
    expect(readFileSync(join(agent, 'auth.json'), 'utf8')).not.toContain(KEY.slice(8));
  });
});
