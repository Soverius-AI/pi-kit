import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isOpenAiEndpoint, redactSecrets, SaveOpenAiEndpointSchema } from '@pi-kit/protocol';
import type { SecretsService } from '../secrets/secrets.service';
import { refreshExistingLocalProviders } from './local-models';
import { OpenAiEndpointService } from './openai-endpoint.service';

describe('manual OpenAI-compatible endpoints', () => {
  let dir: string;
  let path: string;
  const input = { name: 'Inference', baseUrl: 'https://example.test/ai/', models: ['org/model'], apiKey: 'sk-fixture' };
  const keep = vi.fn(async (_id: string, key: string) => ({ value: key, storage: 'auth.json' }));
  const forget = vi.fn();
  const service = new OpenAiEndpointService({ keep, forget } as unknown as SecretsService);
  const file = () => JSON.parse(readFileSync(path, 'utf8'));
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pk-manual-'));
    path = join(dir, 'models.json');
    vi.stubEnv('PI_CODING_AGENT_DIR', dir);
    vi.stubEnv('PI_OFFLINE', '1');
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('sends an authenticated chat completion to a single-model server without discovery', async () => {
    const requests: { url?: string; auth?: string; model?: string }[] = [];
    const server = createServer(async (req, res) => {
      let text = '';
      for await (const chunk of req) text += chunk;
      requests.push({
        url: req.url,
        auth: req.headers.authorization,
        model: text ? JSON.parse(text).model : undefined,
      });
      if (req.url !== '/ai/chat/completions') {
        res.writeHead(404).end();
        return;
      }
      res.setHeader('content-type', 'text/event-stream');
      res.end(
        'data: {"id":"reply","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"},"finish_reason":null}]}\n\ndata: {"id":"reply","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/ai';
      const apiKey = 'sk-literal-$FOO';
      const saved = await service.save({ ...input, baseUrl, apiKey });
      expect(isOpenAiEndpoint(saved.provider)).toBe(true);
      expect(requests).toEqual([]);
      expect(service.read(saved.provider)).toEqual(saved);
      expect(JSON.stringify(saved)).not.toContain('sk-literal');
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
      const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
      const runtime = await ModelRuntime.create();
      const model = runtime.getModel(saved.provider, 'org/model');
      if (!model) throw new Error('Missing manual model');
      expect(runtime.getProvider(saved.provider)?.name).toBe('Inference');
      const answer = await runtime.complete(model, {
        messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
      });
      expect(answer.stopReason).toBe('stop');
      expect(requests).toEqual([{ url: '/ai/chat/completions', auth: 'Bearer ' + apiKey, model: 'org/model' }]);
    } finally {
      server.close();
    }
  });

  it('keeps names, IDs, manual model lists and credentials independent of LiteLLM and local scans', async () => {
    const litellm = { name: 'LiteLLM', apiKey: 'other', models: [{ id: 'alias' }] };
    writeFileSync(path, JSON.stringify({ providers: { litellm } }));
    const a = await service.save(input);
    const b = await service.save({ ...input, name: 'Second', apiKey: '' });
    expect(b.hasApiKey).toBe(false);
    expect(a.provider).not.toBe(b.provider);
    const changes = { provider: a.provider, name: 'Renamed', baseUrl: a.baseUrl, models: ['one', 'two', 'one'] };
    const saved = await service.save(changes);
    expect(saved).toMatchObject({ provider: a.provider, name: 'Renamed', models: ['one', 'two'], hasApiKey: true });
    refreshExistingLocalProviders(dir, [{ baseUrl: a.baseUrl, models: ['unwanted'] }]);
    expect(service.read(a.provider)).toEqual(saved);
    expect(service.read(b.provider)).toEqual(b);
    expect(file().providers.litellm).toEqual(litellm);
    expect(file().providers[a.provider].apiKey).toBe(input.apiKey);
    await expect(service.save({ ...changes, baseUrl: 'https://other.example' })).rejects.toThrow('again');
    expect(service.read(a.provider)).toEqual(saved);
    expect(keep).toHaveBeenCalledOnce();
  });

  it('uses the protected store and removes only its own key when authentication is disabled', async () => {
    keep.mockImplementationOnce(async (id) => ({ storage: 'keychain', value: '!pi-kit-secret get ' + id }));
    const saved = await service.save(input);
    expect(readFileSync(path, 'utf8')).not.toContain(input.apiKey);
    expect(keep).toHaveBeenCalledWith(saved.provider, input.apiKey);
    await service.save({ ...input, provider: saved.provider, apiKey: '' });
    expect(forget).toHaveBeenCalledWith(saved.provider);
    expect(service.read(saved.provider).hasApiKey).toBe(false);
  });

  it('rejects credentials in URLs, other providers, empty models and command keys', async () => {
    for (const baseUrl of [
      'file:///tmp',
      'https://user:pass@example.com',
      'https://example.com/v1?key=value',
      'https://example.com/v1/chat/completions',
    ])
      await expect(service.save({ ...input, baseUrl })).rejects.toThrow('base URL');
    for (const invalid of [{ provider: 'litellm' }, { models: [' '] }, { apiKey: ' !echo test' }, { apiKey: 'a\nb' }])
      expect(SaveOpenAiEndpointSchema.safeParse({ ...input, ...invalid }).success).toBe(false);
    expect(JSON.stringify(redactSecrets(SaveOpenAiEndpointSchema, input))).not.toContain(input.apiKey);
    writeFileSync(path, '{"providers":42}');
    await expect(service.save(input)).rejects.toThrow('models.json');
    expect(readFileSync(path, 'utf8')).toBe('{"providers":42}');
    expect(keep).not.toHaveBeenCalled();
  });
});
