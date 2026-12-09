import type { ModelRuntime } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import { describe, expect, it } from 'vitest';
import { type RunPolicy, RunPolicyScope } from './run-policy';

type Asked = { provider: string; apiKey?: string };

class Runtime {
  static readonly models = [
    { provider: 'anthropic', id: 'claude', baseUrl: 'https://api.anthropic.com' },
    { provider: 'openai', id: 'gpt', baseUrl: 'https://api.openai.com/v1' },
    { provider: 'llama-swap', id: 'qwen', baseUrl: 'http://127.0.0.1:8080/v1' },
    { provider: 'gateway', id: 'team-model', baseUrl: 'http://10.0.0.5:4000/v1' },
    { provider: 'mixed', id: 'near', baseUrl: 'http://127.0.0.1:9000/v1' },
    { provider: 'mixed', id: 'far', baseUrl: 'https://models.example.com/v1' },
  ];

  readonly asked: Asked[] = [];
  readonly checked: string[] = [];
  readonly scoped: ModelRuntime;

  constructor() {
    this.scoped = RunPolicyScope.scopeCredentials({
      getModels: (provider?: string) => Runtime.models.filter((model) => !provider || model.provider === provider),
      getAuth: async (subject: string | { provider: string }, options?: { apiKey?: string }) => {
        const provider = typeof subject === 'string' ? subject : subject.provider;
        this.asked.push({ provider, ...(options?.apiKey ? { apiKey: options.apiKey } : {}) });
        return { auth: { apiKey: options?.apiKey ?? `host-${provider}` } };
      },
      checkAuth: async (provider: string) => {
        this.checked.push(provider);
        return { type: 'api_key', source: 'stored' };
      },
    } as unknown as ModelRuntime);
  }

  static model(provider: string, id: string) {
    const model = Runtime.models.find((entry) => entry.provider === provider && entry.id === id);
    if (!model) throw new Error(`No fixture model ${provider}/${id}.`);
    return model as unknown as Parameters<ModelRuntime['getAuth']>[0];
  }

  key(policy: RunPolicy | undefined, subject: Parameters<ModelRuntime['getAuth']>[0] | string) {
    const ask = async () => (await this.scoped.getAuth(subject as string))?.auth.apiKey;
    return policy ? RunPolicyScope.run(policy, ask) : ask();
  }

  check(policy: RunPolicy, provider: string) {
    return RunPolicyScope.run(policy, () => this.scoped.checkAuth(provider));
  }
}

describe('RunPolicyScope.credential', () => {
  const team = { keys: { anthropic: 'team-key', gateway: 'gateway-key' } };

  it.each([
    { name: 'a provider with a team key', provider: 'anthropic', local: false, credential: 'policy' },
    { name: 'a keyed provider on the local network', provider: 'gateway', local: true, credential: 'policy' },
    { name: 'a local provider without a team key', provider: 'llama-swap', local: true, credential: 'own' },
    { name: 'another provider without a team key', provider: 'openai', local: false, credential: undefined },
  ])('gives $name the $credential credential when the team has keys', ({ provider, local, credential }) => {
    expect(RunPolicyScope.credential(team, provider, local)).toBe(credential);
  });

  it('leaves every provider to the computer when the team has no keys', () => {
    expect(RunPolicyScope.credential({ keys: {} }, 'openai', false)).toBe('own');
    expect(RunPolicyScope.credential({ keys: {} }, 'llama-swap', true)).toBe('own');
    expect(RunPolicyScope.restricts({ keys: {} })).toBe(false);
  });

  it('refuses local providers once the team turned local models off, with or without keys', () => {
    expect(RunPolicyScope.credential({ ...team, localModelsDisabled: true }, 'llama-swap', true)).toBeUndefined();
    expect(RunPolicyScope.credential({ keys: {}, localModelsDisabled: true }, 'llama-swap', true)).toBeUndefined();
    expect(RunPolicyScope.credential({ keys: {}, localModelsDisabled: true }, 'openai', false)).toBe('own');
    expect(RunPolicyScope.credential({ ...team, localModelsDisabled: true }, 'gateway', true)).toBe('policy');
    expect(RunPolicyScope.restricts({ keys: {}, localModelsDisabled: true })).toBe(true);
  });
});

describe('RunPolicyScope.permits', () => {
  const team = { keys: { anthropic: 'team-key' } };
  const runtime = { getModels: (provider?: string) => Runtime.models.filter((model) => model.provider === provider) };

  it('lets a Cloud workspace keep a local session model and adopt a local default under team keys', () => {
    const permits = (subject: Parameters<typeof RunPolicyScope.permits>[2]) =>
      RunPolicyScope.permits(team, runtime as unknown as Pick<ModelRuntime, 'getModels'>, subject);
    expect(permits(Runtime.model('llama-swap', 'qwen'))).toBe(true);
    expect(permits(Runtime.model('anthropic', 'claude'))).toBe(true);
    expect(permits(Runtime.model('openai', 'gpt'))).toBe(false);
    expect(permits('llama-swap')).toBe(true);
    expect(permits('mixed')).toBe(false);
    expect(permits('unknown')).toBe(false);
  });
});

describe('RunPolicyScope.scopeCredentials', () => {
  const team: RunPolicy = { keys: { anthropic: 'team-key', gateway: 'gateway-key' } };

  it("resolves the computer's own credential outside a team run", async () => {
    const runtime = new Runtime();
    await expect(runtime.key(undefined, 'openai')).resolves.toBe('host-openai');
    await expect(runtime.key({ keys: {} }, 'openai')).resolves.toBe('host-openai');
    expect(runtime.asked).toEqual([{ provider: 'openai' }, { provider: 'openai' }]);
  });

  it("runs a keyed provider with the team key and a local provider with the computer's credential", async () => {
    const runtime = new Runtime();
    await expect(runtime.key(team, Runtime.model('anthropic', 'claude'))).resolves.toBe('team-key');
    await expect(runtime.key(team, Runtime.model('llama-swap', 'qwen'))).resolves.toBe('host-llama-swap');
    await expect(runtime.key(team, 'llama-swap')).resolves.toBe('host-llama-swap');
    await expect(runtime.key(team, 'gateway')).resolves.toBe('gateway-key');
    expect(runtime.asked).toEqual([
      { provider: 'anthropic', apiKey: 'team-key' },
      { provider: 'llama-swap' },
      { provider: 'llama-swap' },
      { provider: 'gateway', apiKey: 'gateway-key' },
    ]);
  });

  it('refuses a provider that is neither keyed nor local', async () => {
    const runtime = new Runtime();
    await expect(runtime.key(team, Runtime.model('openai', 'gpt'))).rejects.toThrow(
      'This model has no credential under the run policy.',
    );
    await expect(runtime.key(team, 'unknown')).rejects.toThrow(RunPolicyScope.NO_CREDENTIAL);
    expect(runtime.asked).toEqual([]);
  });

  it('judges a model by its own address and a provider by all of its models', async () => {
    const runtime = new Runtime();
    await expect(runtime.key(team, Runtime.model('mixed', 'near'))).resolves.toBe('host-mixed');
    await expect(runtime.key(team, Runtime.model('mixed', 'far'))).rejects.toThrow(RunPolicyScope.NO_CREDENTIAL);
    await expect(runtime.key(team, 'mixed')).rejects.toThrow(RunPolicyScope.NO_CREDENTIAL);
  });

  it('refuses local providers when the team turned local models off', async () => {
    const runtime = new Runtime();
    const off: RunPolicy = { ...team, localModelsDisabled: true };
    await expect(runtime.key(off, Runtime.model('llama-swap', 'qwen'))).rejects.toThrow(
      'The run policy has turned local models off.',
    );
    await expect(runtime.key({ keys: {}, localModelsDisabled: true }, 'llama-swap')).rejects.toThrow(
      RunPolicyScope.LOCAL_MODELS_OFF,
    );
    await expect(runtime.key({ keys: {}, localModelsDisabled: true }, 'openai')).resolves.toBe('host-openai');
    await expect(runtime.key(off, 'gateway')).resolves.toBe('gateway-key');
  });

  it('reports which providers a team run can use', async () => {
    const runtime = new Runtime();
    await expect(runtime.check(team, 'anthropic')).resolves.toEqual({ type: 'api_key', source: 'run policy' });
    await expect(runtime.check(team, 'llama-swap')).resolves.toEqual({ type: 'api_key', source: 'stored' });
    await expect(runtime.check(team, 'openai')).resolves.toBeUndefined();
    await expect(runtime.check({ ...team, localModelsDisabled: true }, 'llama-swap')).resolves.toBeUndefined();
    await expect(runtime.check({ keys: {} }, 'openai')).resolves.toEqual({ type: 'api_key', source: 'stored' });
    expect(runtime.checked).toEqual(['llama-swap', 'openai']);
  });
});
