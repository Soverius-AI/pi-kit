import { Injectable } from '@nestjs/common';
import type {
  RemoteTeamPolicy,
  RemoteWorkspaceSettingsCommand,
  WorkspaceSettingsResult,
} from '@pi-kit/remote-protocol';
import { CloudRefusal } from '../cloud-host/cloud-refusal';
import { CloudRunPolicy } from '../cloud-host/cloud-run-policy';
import { WorkspaceLocalRuntime } from './workspace-local-runtime';
import { WorkspaceLocalServer } from './workspace-local-server';
import { WorkspaceLogins } from './workspace-logins';
import { WorkspaceModelSettings } from './workspace-model-settings';
import { WorkspaceSkillSettings } from './workspace-skill-settings';

@Injectable()
export class WorkspaceConfigurationService {
  constructor(
    private readonly models: WorkspaceModelSettings,
    private readonly logins: WorkspaceLogins,
    private readonly skills: WorkspaceSkillSettings,
    private readonly localServer: WorkspaceLocalServer,
    private readonly localRuntime: WorkspaceLocalRuntime,
    private readonly policies: CloudRunPolicy,
  ) {}

  async execute(
    { scope, input }: RemoteWorkspaceSettingsCommand,
    policy?: RemoteTeamPolicy,
  ): Promise<WorkspaceSettingsResult> {
    switch (input.action) {
      case 'overview':
      case 'models':
      case 'endpointRead':
      case 'endpointSave':
      case 'endpointRemove':
      case 'defaultModel':
        return this.models.execute(input, policy);
      case 'signIn':
      case 'loginEvents':
      case 'answer':
      case 'cancelLogin':
      case 'signOut':
        return this.logins.execute(scope, input);
      case 'skillSearch':
      case 'skillPreview':
      case 'skillInstall':
      case 'skillProgress':
        return this.skills.execute(scope, input);
      case 'localServerTest':
      case 'localServerSave':
        this.requireLocalModels();
        return this.localServer.execute(input);
      case 'localRuntimeStatus':
      case 'localRuntimeHardware':
      case 'localRuntimeModels':
      case 'localRuntimeCatalog':
      case 'localRuntimeInstall':
      case 'localRuntimeDownload':
      case 'localRuntimeRetry':
      case 'localRuntimeDismiss':
      case 'localRuntimeCancel':
      case 'localRuntimeStart':
      case 'localRuntimeStop':
      case 'localRuntimeRemoveModel':
        this.requireLocalModels();
        return this.localRuntime.execute(input);
    }
  }

  private requireLocalModels(): void {
    if (this.policies.localModelsDisabled)
      throw CloudRefusal.conflict('host.local-models-off', CloudRunPolicy.LOCAL_MODELS_OFF);
  }
}
