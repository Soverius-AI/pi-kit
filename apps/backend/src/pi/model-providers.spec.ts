import { describe, expect, it } from 'vitest';
import { localAddress, modelProviders } from './model-providers';

type Status = {
  configured: boolean;
  source?: 'stored' | 'runtime' | 'environment' | 'fallback' | 'models_json_key' | 'models_json_command';
};
const runtime = (table: Record<string, { name: string; subscription?: boolean; status: Status }>) =>
  ({
    getProvider: (id: string) => (table[id] ? { name: table[id].name } : undefined),
    getProviderAuthStatus: (id: string) => table[id].status,
    isUsingSubscription: (id: string) => table[id].subscription ?? false,
  }) as never;

describe('localAddress', () => {
  it('knows loopback and private addresses and nothing else', () => {
    expect(localAddress('http://localhost:8080/v1')).toBe('localhost:8080');
    expect(localAddress('http://127.0.0.1:11434/v1')).toBe('127.0.0.1:11434');
    expect(localAddress('http://[::1]:9000')).toBe('::1:9000');
    expect(localAddress('http://192.168.1.20:8000')).toBe('192.168.1.20:8000');
    expect(localAddress('https://api.openai.com/v1')).toBeUndefined();
    expect(localAddress('not a url')).toBeUndefined();
    expect(localAddress(undefined)).toBeUndefined();
  });

  it('knows link-local addresses, IPv6 private ranges, `.local` and single-label names', () => {
    expect(localAddress('http://169.254.10.2:8080/v1')).toBe('169.254.10.2:8080');
    expect(localAddress('http://172.16.4.1/v1')).toBe('172.16.4.1');
    expect(localAddress('http://[fd12:3456::1]:8080')).toBe('fd12:3456::1:8080');
    expect(localAddress('http://[fe80::1]:8080')).toBe('fe80::1:8080');
    expect(localAddress('http://studio.local:11434/v1')).toBe('studio.local:11434');
    expect(localAddress('http://ollama:11434/v1')).toBe('ollama:11434');
    expect(localAddress('http://local/v1')).toBe('local');
    expect(localAddress('http://localhost.:8080')).toBe('localhost:8080');
    expect(localAddress('http://2130706433:8080')).toBe('127.0.0.1:8080');
  });

  it('does not take a public name or address that only starts like a private one for local', () => {
    expect(localAddress('http://10.example.com/v1')).toBeUndefined();
    expect(localAddress('http://192.168.example.com/v1')).toBeUndefined();
    expect(localAddress('http://172.32.0.1/v1')).toBeUndefined();
    expect(localAddress('http://11.0.0.1/v1')).toBeUndefined();
    expect(localAddress('http://[2001:db8::1]/v1')).toBeUndefined();
    expect(localAddress('http://example.local.evil.com/v1')).toBeUndefined();
  });
});

describe('modelProviders', () => {
  it('updates the old LiteLLM label without changing provider ids or user-defined names', () => {
    for (const [name, expected] of [
      ['LiteLLM', 'OpenAI-compatible endpoint'],
      ['Team server', 'Team server'],
    ]) {
      const rt = runtime({ litellm: { name, status: { configured: true, source: 'models_json_key' } } });
      expect(modelProviders(rt, [{ provider: 'litellm' }])).toEqual([
        { id: 'litellm', name: expected, kind: 'api-key' },
      ]);
    }
  });

  it('says how each provider is signed in and orders subscription, key, environment, local', () => {
    const rt = runtime({
      'llama-swap': { name: 'llama-swap', status: { configured: true, source: 'models_json_key' } },
      google: { name: 'Google', status: { configured: true, source: 'environment' } },
      openrouter: { name: 'OpenRouter', status: { configured: true, source: 'stored' } },
      anthropic: { name: 'Anthropic', subscription: true, status: { configured: true, source: 'stored' } },
    });
    const list = modelProviders(rt, [
      { provider: 'llama-swap', baseUrl: 'http://localhost:8080/v1' },
      { provider: 'llama-swap', baseUrl: 'http://localhost:8080/v1' },
      { provider: 'google', baseUrl: 'https://generativelanguage.googleapis.com' },
      { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' },
      { provider: 'anthropic', baseUrl: 'https://api.anthropic.com' },
    ]);
    expect(list).toEqual([
      { id: 'anthropic', name: 'Anthropic', kind: 'subscription' },
      { id: 'openrouter', name: 'OpenRouter', kind: 'api-key' },
      { id: 'google', name: 'Google', kind: 'environment' },
      { id: 'llama-swap', name: 'llama-swap', kind: 'local', address: 'localhost:8080' },
    ]);
  });
});
