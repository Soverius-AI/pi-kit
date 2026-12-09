import { CloudHttp, CloudProblem } from '@pi-kit/remote-cloud-http';
import {
  REMOTE_WORKSPACE_TIMEOUT_MS,
  WorkspaceSettingsResultSchema,
  type WorkspaceSettingsInput,
  type WorkspaceSettingsResult,
} from '@pi-kit/remote-protocol';
import { WorkspacePolicy } from './workspace/workspace-state';

export type WorkspaceSettingsSend = (
  input: WorkspaceSettingsInput,
  signal?: AbortSignal,
) => Promise<WorkspaceSettingsResult>;
export type WorkspaceSettingsOverview = Extract<WorkspaceSettingsResult, { kind: 'overview' }>;

export class WorkspaceConfigurationApi {
  private static readonly skillPollMs = 1000;
  private static readonly skillFollowMs = 120_000;
  private readonly http: CloudHttp;

  constructor(host: string) {
    this.http = new CloudHttp(`/hosts/${encodeURIComponent(host)}/workspace/configuration`);
  }

  static channel(host: () => string): WorkspaceSettingsSend {
    return (input, signal) => new WorkspaceConfigurationApi(host()).send(input, signal);
  }

  static async overview(send: WorkspaceSettingsSend, signal?: AbortSignal): Promise<WorkspaceSettingsOverview> {
    const result = await send({ action: 'overview' }, signal);
    if (result.kind !== 'overview') throw new CloudProblem({ key: 'cloud.workspace.configuration.noSettings' });
    return result;
  }

  static async settle(
    send: WorkspaceSettingsSend,
    initial: WorkspaceSettingsResult,
    signal: AbortSignal,
  ): Promise<WorkspaceSettingsResult> {
    const deadline = Date.now() + WorkspaceConfigurationApi.skillFollowMs;
    let result = initial;
    while (result.kind === 'skillPending' && Date.now() < deadline && !signal.aborted) {
      await WorkspacePolicy.pause(WorkspaceConfigurationApi.skillPollMs, signal);
      result = await send({ action: 'skillProgress', id: result.id }, signal);
    }
    return result;
  }

  async send(body: WorkspaceSettingsInput, signal?: AbortSignal) {
    return WorkspaceSettingsResultSchema.parse(
      await this.http.json('', { method: 'POST', body, signal, timeout: REMOTE_WORKSPACE_TIMEOUT_MS }, (response) =>
        CloudHttp.problem(response, 'cloud.workspace.problems.unconfirmed'),
      ),
    );
  }

  settle(initial: WorkspaceSettingsResult, signal: AbortSignal): Promise<WorkspaceSettingsResult> {
    return WorkspaceConfigurationApi.settle((input, scope) => this.send(input, scope), initial, signal);
  }
}
