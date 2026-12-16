import { Inject, Injectable } from '@nestjs/common';
import { WorkspaceLocalInputSchemas, type WorkspaceSettingsInput } from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { HostConnectionsService } from '../hosts/host-connections.service';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { TeamPolicyService } from '../teams/team-policy.service';
import { AuthorizedDispatch, type DispatchNeed } from './authorized-dispatch.service';

@Injectable()
export class HostConfigurationService {
  private static readonly AUDITED = [
    'defaultModel',
    'signIn',
    'signOut',
    'skillInstall',
    'endpointSave',
    'endpointRemove',
    'localServerSave',
    'localRuntimeInstall',
    'localRuntimeDownload',
    'localRuntimeRetry',
    'localRuntimeStart',
    'localRuntimeStop',
    'localRuntimeRemoveModel',
  ];
  private static readonly POLICY_BOUND = ['models', 'defaultModel'];
  private static readonly LOCAL_MODELS: string[] = WorkspaceLocalInputSchemas.map(
    (schema) => schema.shape.action.value,
  );
  private static readonly NEED: DispatchNeed & { write: true } = {
    role: 'owner',
    write: true,
    refusal: {
      code: 'host.configuration-owner-required',
      message: 'Only the team owner can configure this workspace.',
    },
    ready: (overview) => {
      if (overview.state !== 'online' || !overview.canControl || !overview.workspace?.canConfigure)
        throw CloudProblem.conflict(
          'host.configuration-unsupported',
          'Connect a compatible workspace with remote control enabled.',
        );
    },
  };

  private static readonly LOCAL_MODELS_NEED: DispatchNeed & { write: true } = {
    ...HostConfigurationService.NEED,
    ready: (overview, grant) => {
      HostConfigurationService.NEED.ready?.(overview, grant);
      if (overview.state !== 'online' || !overview.workspace?.canSetUpLocalModels)
        throw CloudProblem.conflict(
          'host.local-models-unsupported',
          'Update pi-kit on this computer to set up local models.',
        );
    },
  };

  constructor(
    @Inject(AuthorizedDispatch) private readonly dispatch: AuthorizedDispatch,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
    @Inject(TeamPolicyService) private readonly policies: TeamPolicyService,
  ) {}

  async execute(host: string, auth: CloudCredentials, input: WorkspaceSettingsInput) {
    const access = await this.dispatch.openTeamHost(
      host,
      auth,
      HostConfigurationService.LOCAL_MODELS.includes(input.action)
        ? HostConfigurationService.LOCAL_MODELS_NEED
        : HostConfigurationService.NEED,
    );
    const scope = Digest.sha256(JSON.stringify([access.teamId, host, access.actor]));
    const policy = HostConfigurationService.POLICY_BOUND.includes(input.action)
      ? await this.policies.get(access.teamId)
      : undefined;
    const result = await this.dispatch.run(access, {
      audit: HostConfigurationService.AUDITED.includes(input.action)
        ? { action: `workspace.configuration.${input.action}`, target: host }
        : undefined,
      send: () => this.connections.dispatch(host, { type: 'workspaceSettings', scope, input }, policy),
    });
    if (result.status !== 'workspaceSettings')
      throw result.status === 'rejected'
        ? CloudProblem.conflict('thread.host-rejected', result.message)
        : CloudProblem.conflict('host.configuration-unconfirmed', 'The workspace did not confirm the change.');
    if (result.result.kind === 'failure')
      throw CloudProblem.conflict(result.result.code ?? 'thread.host-rejected', result.result.message);
    return result.result;
  }
}
