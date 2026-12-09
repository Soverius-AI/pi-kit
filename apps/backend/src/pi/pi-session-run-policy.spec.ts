import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiteLlmService } from '../setup/litellm.service';
import { PiPluginService } from './pi-plugin.service';
import { PiSessionService } from './pi-session.service';
import { type RunPolicy, RunPolicyScope } from './run-policy';
import { ThreadProtectionTesting } from './thread-protection.testing';
import { TrustService } from './trust.service';

vi.mock('./load-pi', () => ({
  loadPi: () => import('@earendil-works/pi-coding-agent'),
  loadPiMcp: () => import('@earendil-works/pi-mcp'),
}));
const { startFakeModel } = await import(new URL('../../../../e2e/support/fake-model.mjs', import.meta.url).href);

describe('PiSessionService under a team run policy', () => {
  const team: RunPolicy = { keys: { gateway: 'team-key' }, adoptDefaultModel: true };
  const refusals = { credential: 'No credential in this policy.', local: 'This policy turned local models off.' };
  let base: string;
  let sessions: PiSessionService;
  let id: string;
  let model: { url: string; stop(): Promise<void> };
  let credentials: (string | undefined)[];

  const choose = (provider: string, modelId: string) => sessions.setModel(id, { provider, modelId });
  const prompt = (policy: RunPolicy) =>
    RunPolicyScope.run(policy, () => sessions.prompt(id, 'Begin.')).catch(() => undefined);
  const reopened = async (policy: RunPolicy) => {
    await RunPolicyScope.run(policy, () => sessions.open(id, { cwd: base }));
    return (await sessions.models(id)).current;
  };

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'pk-session-policy-'));
    const agent = join(base, 'agent');
    mkdirSync(agent);
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_OFFLINE', '1');
    credentials = [];
    model = await startFakeModel({
      answer: (_body: unknown, headers: { authorization?: string }) => {
        credentials.push(headers.authorization);
        return 'Done.';
      },
    });
    const provider = (baseUrl: string, apiKey: string, modelId: string) => ({
      baseUrl,
      api: 'openai-completions',
      apiKey,
      models: [{ id: modelId, contextWindow: 8192 }],
    });
    writeFileSync(
      join(agent, 'models.json'),
      JSON.stringify({
        providers: {
          'llama-swap': provider(model.url, 'computer-key', 'local-model'),
          gateway: provider(model.url, 'computer-gateway-key', 'team-model'),
          remote: provider('https://models.example.invalid/v1', 'computer-remote-key', 'far-model'),
        },
      }),
    );
    writeFileSync(
      join(agent, 'settings.json'),
      JSON.stringify({ defaultProvider: 'llama-swap', defaultModel: 'local-model' }),
    );
    sessions = new PiSessionService(
      new TrustService(),
      new PiPluginService(),
      { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
      ThreadProtectionTesting.bypass(),
    );
    id = randomUUID();
    await sessions.open(id, { cwd: base });
  });

  afterEach(async () => {
    sessions?.onModuleDestroy();
    await model?.stop();
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  });

  it('runs a local model with the computer’s own credential although the team has keys', async () => {
    expect(sessions.runRefusal(id, team)).toBeUndefined();
    await prompt(team);
    expect(credentials).toEqual(['Bearer computer-key']);
  });

  it('runs a keyed provider with the team key', async () => {
    await choose('gateway', 'team-model');
    expect(sessions.runRefusal(id, team)).toBeUndefined();
    await prompt(team);
    expect(credentials).toEqual(['Bearer team-key']);
  });

  it('refuses a provider that has no team key and is not local, and sends nothing', async () => {
    await choose('remote', 'far-model');
    expect(sessions.runRefusal(id, team)).toBe(RunPolicyScope.NO_CREDENTIAL);
    expect(sessions.runRefusal(id, { keys: {} })).toBeUndefined();
    await prompt(team);
    expect(credentials).toEqual([]);
  });

  it('refuses the local model once the team turned local models off, with or without keys', async () => {
    const off = { ...team, localModelsDisabled: true };
    expect(sessions.runRefusal(id, off)).toBe(RunPolicyScope.LOCAL_MODELS_OFF);
    expect(sessions.runRefusal(id, { keys: {}, localModelsDisabled: true, refusals })).toBe(refusals.local);
    expect(sessions.runRefusal(id, { keys: { gateway: 'team-key' }, refusals })).toBeUndefined();
    await prompt(off);
    expect(credentials).toEqual([]);
    await choose('gateway', 'team-model');
    expect(sessions.runRefusal(id, off)).toBeUndefined();
  });

  it('moves a Cloud workspace session from an unusable model to the local default model', async () => {
    await choose('remote', 'far-model');
    await expect(reopened(team)).resolves.toEqual({ provider: 'llama-swap', id: 'local-model' });
    expect(sessions.runRefusal(id, team)).toBeUndefined();
  });

  it('keeps a usable session model and does not adopt a local default the team turned off', async () => {
    await choose('gateway', 'team-model');
    await expect(reopened(team)).resolves.toEqual({ provider: 'gateway', id: 'team-model' });
    await choose('remote', 'far-model');
    await expect(reopened({ ...team, localModelsDisabled: true })).resolves.toEqual({
      provider: 'remote',
      id: 'far-model',
    });
  });
});
