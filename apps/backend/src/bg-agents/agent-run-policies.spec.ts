import type { Models } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import { describe, expect, it } from 'vitest';
import { type RunCredentials, RunPolicyScope } from '../pi/run-policy';
import { AgentRunPolicies } from './agent-run-policies';

class Runtime {
  static readonly models = [
    { provider: 'anthropic', id: 'claude', baseUrl: 'https://api.anthropic.com' },
    { provider: 'openai', id: 'gpt', baseUrl: 'https://api.openai.com/v1' },
    { provider: 'llama-swap', id: 'qwen', baseUrl: 'http://127.0.0.1:8080/v1' },
  ];
  static readonly team: RunCredentials = {
    keys: { anthropic: 'team-key' },
    refusals: { credential: 'No team credential.', local: 'Local models are off.' },
  };

  readonly policies = new AgentRunPolicies();
  readonly models: Models;

  constructor() {
    const runtime = RunPolicyScope.scopeCredentials({
      getModels: (provider?: string) => Runtime.models.filter((model) => !provider || model.provider === provider),
      getAuth: async (subject: { provider: string }, options?: { apiKey?: string }) => ({
        auth: { apiKey: options?.apiKey ?? `host-${subject.provider}` },
      }),
      checkAuth: async () => undefined,
    } as unknown as ModelRuntime);
    const request = async (model: { provider: string }) =>
      (await runtime.getAuth(model as Parameters<ModelRuntime['getAuth']>[0]))?.auth.apiKey;
    this.models = this.policies.models({
      streamSimple: (model: { provider: string }) => request(model),
      completeSimple: (model: { provider: string }) => request(model),
    } as unknown as Models);
  }

  static model(provider: string) {
    const model = Runtime.models.find((entry) => entry.provider === provider);
    if (!model) throw new Error(`No fixture model for ${provider}.`);
    return model as unknown as Parameters<Models['streamSimple']>[0];
  }

  key(provider: string, sessionId?: string, call: 'streamSimple' | 'completeSimple' = 'streamSimple') {
    const send = this.models[call] as unknown as (
      model: unknown,
      context: unknown,
      options: unknown,
    ) => Promise<string | undefined>;
    return send(Runtime.model(provider), { messages: [] }, sessionId ? { sessionId } : undefined);
  }
}

describe('AgentRunPolicies', () => {
  it('sends an agent’s requests with the key of the run policy it started under', async () => {
    const runtime = new Runtime();
    runtime.policies.bind('7', 'session-7', Runtime.team);
    await expect(runtime.key('anthropic', 'session-7')).resolves.toBe('team-key');
    await expect(runtime.key('anthropic', 'session-7', 'completeSimple')).resolves.toBe('team-key');
  });

  it('leaves a local provider of such an agent to the computer’s own credential', async () => {
    const runtime = new Runtime();
    runtime.policies.bind('7', 'session-7', Runtime.team);
    await expect(runtime.key('llama-swap', 'session-7')).resolves.toBe('host-llama-swap');
  });

  it('refuses a provider the policy has no key for, and local providers once the policy turns them off', async () => {
    const runtime = new Runtime();
    runtime.policies.bind('7', 'session-7', Runtime.team);
    runtime.policies.bind('8', 'session-8', { ...Runtime.team, localModelsDisabled: true });
    await expect(runtime.key('openai', 'session-7')).rejects.toThrow('No team credential.');
    await expect(runtime.key('llama-swap', 'session-8')).rejects.toThrow('Local models are off.');
  });

  it('keeps another agent, and a request inside a foreign policy scope, on the computer’s own credential', async () => {
    const runtime = new Runtime();
    runtime.policies.bind('7', 'session-7', Runtime.team);
    await expect(runtime.key('anthropic', 'session-9')).resolves.toBe('host-anthropic');
    await expect(RunPolicyScope.run(Runtime.team, () => runtime.key('openai', 'session-9'))).resolves.toBe(
      'host-openai',
    );
    await expect(RunPolicyScope.run(Runtime.team, () => runtime.key('openai'))).resolves.toBe('host-openai');
  });

  it('refuses every request of an agent whose policy ended with the backend, until it is forgotten', async () => {
    const runtime = new Runtime();
    runtime.policies.end('7', 'session-7');
    expect(runtime.policies.lost('7')).toBe(true);
    expect(() => runtime.key('anthropic', 'session-7')).toThrow(AgentRunPolicies.ENDED);
    runtime.policies.forget('7');
    await expect(runtime.key('anthropic', 'session-7')).resolves.toBe('host-anthropic');
  });
});
