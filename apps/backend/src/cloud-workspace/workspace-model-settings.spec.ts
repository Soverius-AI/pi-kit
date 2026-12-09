import { ConflictException } from '@nestjs/common';
import { WorkspaceSettingsResultSchema } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import type { CloudRunPolicy } from '../cloud-host/cloud-run-policy';
import type { AvailableModel, PiConfigService } from '../pi/pi-config.service';
import type { ResourcesService } from '../pi/resources.service';
import { WorkspaceModelSettings } from './workspace-model-settings';

class Settings {
  static readonly team = { requiredSkills: [], keys: { anthropic: 'team-key' } };
  static readonly available: AvailableModel[] = [
    { provider: 'anthropic', id: 'claude', name: 'Claude', local: false },
    { provider: 'openai', id: 'gpt', name: 'GPT', local: false },
    { provider: 'llama-swap', id: 'qwen', name: 'Qwen', local: true },
  ];

  localModelsDisabled = false;
  readonly patched: unknown[] = [];
  readonly actions: WorkspaceModelSettings;

  constructor() {
    this.actions = new WorkspaceModelSettings(
      { defaultCwd: '/workspace' },
      {
        availableModels: async () => Settings.available,
        providerList: async () => [
          {
            id: 'anthropic',
            name: 'Anthropic',
            methods: ['api_key'],
            configured: true,
            stored: true,
            source: 'stored',
          },
        ],
        settings: async () => ({ defaultProvider: 'anthropic', defaultModel: 'claude' }),
        patch: async (cwd: string, patch: unknown) => {
          this.patched.push([cwd, patch]);
        },
      } as unknown as PiConfigService,
      {
        overview: async () => ({
          items: [
            { type: 'skills', scope: 'user', name: 'review', enabled: true },
            { type: 'skills', scope: 'project', name: 'local', enabled: true },
            { type: 'prompts', scope: 'user', name: 'ship', enabled: true },
          ],
          errors: [],
        }),
      } as unknown as ResourcesService,
      {
        credentials: ({ keys }: { keys: Record<string, string> }) => ({
          keys,
          ...(this.localModelsDisabled ? { localModelsDisabled: true } : {}),
        }),
      } as unknown as CloudRunPolicy,
    );
  }

  async models(policy?: typeof Settings.team | { requiredSkills: string[]; keys: Record<string, string> }) {
    const result = await this.actions.execute({ action: 'models' }, policy);
    expect(WorkspaceSettingsResultSchema.parse(result)).toEqual(result);
    return result.kind === 'models'
      ? result.models.map(({ provider, local }) => (local ? `${provider}*` : provider))
      : [];
  }

  choose(provider: string, modelId: string, policy?: typeof Settings.team) {
    return this.actions.execute({ action: 'defaultModel', model: { provider, modelId } }, policy);
  }
}

describe('WorkspaceModelSettings', () => {
  it('keeps the overview as it was: providers, user skills and the default model', async () => {
    await expect(new Settings().actions.execute({ action: 'overview' })).resolves.toEqual({
      kind: 'overview',
      providers: [{ id: 'anthropic', name: 'Anthropic', methods: ['api_key'], configured: true, stored: true }],
      skills: [{ name: 'review', enabled: true }],
      defaultModel: { provider: 'anthropic', modelId: 'claude' },
    });
  });

  it('lists every model and marks the local ones when the team has no keys', async () => {
    const settings = new Settings();
    await expect(settings.models()).resolves.toEqual(['anthropic', 'openai', 'llama-swap*']);
    await expect(settings.models({ requiredSkills: [], keys: {} })).resolves.toEqual([
      'anthropic',
      'openai',
      'llama-swap*',
    ]);
  });

  it('lists only models a Cloud run can use when the team has keys: keyed and local providers', async () => {
    await expect(new Settings().models(Settings.team)).resolves.toEqual(['anthropic', 'llama-swap*']);
  });

  it('leaves local models out once the team turned them off', async () => {
    const settings = new Settings();
    settings.localModelsDisabled = true;
    await expect(settings.models(Settings.team)).resolves.toEqual(['anthropic']);
    await expect(settings.models()).resolves.toEqual(['anthropic', 'openai']);
  });

  it('saves a default model that a Cloud run can use', async () => {
    const settings = new Settings();
    await expect(settings.choose('llama-swap', 'qwen', Settings.team)).resolves.toEqual({ kind: 'ok' });
    expect(settings.patched).toEqual([['/workspace', { defaultModel: { provider: 'llama-swap', modelId: 'qwen' } }]]);
  });

  it('refuses a default model that would fail under the team policy', async () => {
    const settings = new Settings();
    await expect(settings.choose('openai', 'gpt', Settings.team)).rejects.toThrow(
      'This model has no credential in the active team policy.',
    );
    settings.localModelsDisabled = true;
    const off = await settings.choose('llama-swap', 'qwen', Settings.team).catch((error: unknown) => error);
    expect(off).toBeInstanceOf(ConflictException);
    expect((off as ConflictException).getResponse()).toEqual({
      statusCode: 409,
      message: 'The team has turned local models off.',
      error: 'Conflict',
      code: 'host.local-models-off',
    });
    await expect(settings.choose('anthropic', 'missing')).rejects.toThrow(
      'Choose a model available on this workspace.',
    );
    expect(settings.patched).toEqual([]);
  });
});
