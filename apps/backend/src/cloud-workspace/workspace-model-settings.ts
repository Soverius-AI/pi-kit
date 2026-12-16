import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { RemoteTeamPolicy, WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { CloudRefusal } from '../cloud-host/cloud-refusal';
import { CloudRunPolicy } from '../cloud-host/cloud-run-policy';
import { type AvailableModel, PiConfigService } from '../pi/pi-config.service';
import { ResourcesService } from '../pi/resources.service';
import { localAddress } from '../pi/model-providers';
import { OpenAiEndpointService } from '../setup/openai-endpoint.service';
import { RunPolicyScope } from '../pi/run-policy';

type ModelSettingsInput = Extract<
  WorkspaceSettingsInput,
  { action: 'overview' | 'models' | 'defaultModel' | 'endpointRead' | 'endpointSave' | 'endpointRemove' }
>;

@Injectable()
export class WorkspaceModelSettings {
  constructor(
    @Inject(CONFIG) private readonly config: Pick<BackendConfig, 'defaultCwd'>,
    private readonly pi: PiConfigService,
    private readonly resources: ResourcesService,
    private readonly policies: CloudRunPolicy,
    private readonly endpoints: OpenAiEndpointService,
  ) {}

  async execute(input: ModelSettingsInput, policy?: RemoteTeamPolicy): Promise<WorkspaceSettingsResult> {
    const cwd = this.config.defaultCwd;
    switch (input.action) {
      case 'overview': {
        const [providers, resources, { defaultProvider, defaultModel }] = await Promise.all([
          this.pi.providerList(),
          this.resources.overview(cwd),
          this.pi.settings(cwd),
        ]);
        return {
          kind: 'overview',
          canSetUpEndpoints: true,
          providers: providers.slice(0, 200).map(({ id, name, methods, configured, stored }) => ({
            id,
            name,
            methods,
            configured,
            stored,
          })),
          skills: resources.items
            .filter(({ type, scope }) => type === 'skills' && scope === 'user')
            .slice(0, 250)
            .map(({ name, enabled }) => ({ name, enabled })),
          defaultModel: defaultProvider && defaultModel ? { provider: defaultProvider, modelId: defaultModel } : null,
        };
      }
      case 'endpointRead':
        return { kind: 'endpoint', endpoint: this.endpoints.read(input.provider) };
      case 'endpointSave':
        if (this.policies.localModelsDisabled && localAddress(input.endpoint.baseUrl))
          throw CloudRefusal.conflict('host.local-models-off', CloudRunPolicy.LOCAL_MODELS_OFF);
        return { kind: 'endpoint', endpoint: await this.endpoints.save(input.endpoint) };
      case 'endpointRemove':
        // Validate that this is a managed connection before removing its config and stored credential.
        this.endpoints.read(input.provider);
        await this.pi.removeProvider(input.provider);
        return { kind: 'ok' };
      case 'models':
        return {
          kind: 'models',
          models: (await this.pi.availableModels())
            .filter((model) => this.usable(model, policy))
            .slice(0, 3000)
            .map(({ provider, id, name, local }) => ({
              provider,
              modelId: id,
              name,
              ...(local ? { local: true as const } : {}),
            })),
        };
      case 'defaultModel': {
        const { provider, modelId } = input.model;
        const model = (await this.pi.availableModels()).find(
          (entry) => entry.provider === provider && entry.id === modelId,
        );
        if (!model) throw new ConflictException('Choose a model available on this workspace.');
        if (!this.usable(model, policy))
          throw model.local
            ? CloudRefusal.conflict('host.local-models-off', CloudRunPolicy.LOCAL_MODELS_OFF)
            : new ConflictException(CloudRunPolicy.NO_TEAM_CREDENTIAL);
        await this.pi.patch(cwd, { defaultModel: input.model });
        return { kind: 'ok' };
      }
    }
  }

  private usable({ provider, local }: AvailableModel, policy?: RemoteTeamPolicy): boolean {
    const credentials = this.policies.credentials(policy ?? { keys: {} });
    return !RunPolicyScope.restricts(credentials) || !!RunPolicyScope.credential(credentials, provider, local);
  }
}
