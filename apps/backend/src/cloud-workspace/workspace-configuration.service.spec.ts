import { ConflictException } from '@nestjs/common';
import { WorkspaceSettingsInputSchema, type WorkspaceSettingsInput } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import type { CloudRunPolicy } from '../cloud-host/cloud-run-policy';
import { WorkspaceConfigurationService } from './workspace-configuration.service';
import type { WorkspaceLocalRuntime } from './workspace-local-runtime';
import type { WorkspaceLocalServer } from './workspace-local-server';
import type { WorkspaceLogins } from './workspace-logins';
import type { WorkspaceModelSettings } from './workspace-model-settings';
import type { WorkspaceSkillSettings } from './workspace-skill-settings';

class Dispatcher {
  static readonly scope = 'a'.repeat(64);
  static readonly id = '6f1c2a4e-8b7d-4c3a-9e5f-0a1b2c3d4e5f';
  static readonly policy = { requiredSkills: [], keys: { anthropic: 'team-key' } };
  static readonly skill = { name: 'review', source: 'soverius/review' };
  static readonly groups: Record<string, WorkspaceSettingsInput[]> = {
    models: [
      { action: 'overview' },
      { action: 'endpointRead', provider: 'custom-openai-' + 'a'.repeat(32) },
      { action: 'endpointRemove', provider: 'custom-openai-' + 'a'.repeat(32) },
      { action: 'endpointSave', endpoint: { name: 'Acme', baseUrl: 'https://acme.test/v1', models: ['one'] } },
      { action: 'models' },
      { action: 'defaultModel', model: { provider: 'anthropic', modelId: 'claude' } },
    ],
    logins: [
      { action: 'signIn', login: { provider: 'openai', type: 'api_key' } },
      { action: 'loginEvents', id: Dispatcher.id, cursor: 0 },
      { action: 'answer', id: Dispatcher.id, answer: { promptId: 'p', value: 'v' } },
      { action: 'cancelLogin', id: Dispatcher.id },
      { action: 'signOut', provider: 'openai' },
    ],
    skills: [
      { action: 'skillSearch', query: { q: 'review' } },
      { action: 'skillPreview', skill: Dispatcher.skill },
      { action: 'skillInstall', skill: { ...Dispatcher.skill, commit: 'c'.repeat(40) } },
      { action: 'skillProgress', id: Dispatcher.id },
    ],
    localServer: [
      { action: 'localServerTest', baseUrl: 'http://127.0.0.1:8080' },
      { action: 'localServerSave', baseUrl: 'http://127.0.0.1:8080', models: ['qwen'] },
    ],
    localRuntime: [
      { action: 'localRuntimeStatus' },
      { action: 'localRuntimeHardware' },
      { action: 'localRuntimeModels' },
      { action: 'localRuntimeCatalog', query: 'qwen' },
      { action: 'localRuntimeInstall', tools: ['llama-swap'] },
      { action: 'localRuntimeDownload', selection: 'c'.repeat(64), accept: true },
      { action: 'localRuntimeRetry' },
      { action: 'localRuntimeDismiss' },
      { action: 'localRuntimeCancel' },
      { action: 'localRuntimeStart' },
      { action: 'localRuntimeStop' },
      { action: 'localRuntimeRemoveModel', modelId: 'd'.repeat(64), accept: true },
    ],
  };
  static readonly routed = Object.entries(Dispatcher.groups).flatMap(([group, inputs]) =>
    inputs.map((input) => ({ group, input })),
  );

  readonly seen: unknown[][] = [];
  localModelsDisabled = false;
  readonly configuration: WorkspaceConfigurationService;

  constructor() {
    const group = (name: string) => ({
      execute: async (...args: unknown[]) => {
        this.seen.push([name, ...args]);
        return { kind: 'ok' };
      },
    });
    this.configuration = new WorkspaceConfigurationService(
      group('models') as unknown as WorkspaceModelSettings,
      group('logins') as unknown as WorkspaceLogins,
      group('skills') as unknown as WorkspaceSkillSettings,
      group('localServer') as unknown as WorkspaceLocalServer,
      group('localRuntime') as unknown as WorkspaceLocalRuntime,
      Object.defineProperty({}, 'localModelsDisabled', {
        get: () => this.localModelsDisabled,
      }) as unknown as CloudRunPolicy,
    );
  }

  execute(input: WorkspaceSettingsInput) {
    return this.configuration.execute({ type: 'workspaceSettings', scope: Dispatcher.scope, input }, Dispatcher.policy);
  }
}

describe('WorkspaceConfigurationService', () => {
  it('covers every action of the wire schema', () => {
    expect(Dispatcher.routed.map(({ input }) => input.action).sort()).toEqual(
      WorkspaceSettingsInputSchema.options.map((option) => option.shape.action.value).sort(),
    );
    for (const { input } of Dispatcher.routed) expect(WorkspaceSettingsInputSchema.parse(input)).toEqual(input);
  });

  it.each(Dispatcher.routed)('hands $input.action to the $group actions', async ({ group, input }) => {
    const dispatcher = new Dispatcher();
    await expect(dispatcher.execute(input)).resolves.toEqual({ kind: 'ok' });
    expect(dispatcher.seen).toEqual([
      group === 'models'
        ? [group, input, Dispatcher.policy]
        : group === 'logins' || group === 'skills'
          ? [group, Dispatcher.scope, input]
          : [group, input],
    ]);
  });

  it.each([...Dispatcher.groups['localServer'], ...Dispatcher.groups['localRuntime']])(
    'refuses $action once the team turned local models off',
    async (input) => {
      const dispatcher = new Dispatcher();
      dispatcher.localModelsDisabled = true;
      const refusal = await dispatcher.execute(input).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(ConflictException);
      expect((refusal as ConflictException).getResponse()).toEqual({
        statusCode: 409,
        message: 'The team has turned local models off.',
        error: 'Conflict',
        code: 'host.local-models-off',
      });
      expect(dispatcher.seen).toEqual([]);
    },
  );

  it('keeps the other settings available while local models are off', async () => {
    const dispatcher = new Dispatcher();
    dispatcher.localModelsDisabled = true;
    await expect(dispatcher.execute({ action: 'overview' })).resolves.toEqual({ kind: 'ok' });
    await expect(dispatcher.execute({ action: 'signOut', provider: 'openai' })).resolves.toEqual({ kind: 'ok' });
  });
});
