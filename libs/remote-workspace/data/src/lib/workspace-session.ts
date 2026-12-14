import { CloudHttp } from '@pi-kit/remote-cloud-http';
import {
  RemoteWorkspaceCheckSchema,
  RemoteWorkspaceSelectionSchema,
  RemoteWorkspaceReceiptSchema,
  REMOTE_WORKSPACE_TIMEOUT_MS,
  type RemoteWorkspaceAddProject,
  type RemoteWorkspaceSession,
} from '@pi-kit/remote-protocol';

export class WorkspaceSessionApi {
  private readonly http: CloudHttp;

  constructor(host: string) {
    this.http = new CloudHttp(`/hosts/${encodeURIComponent(host)}/workspace`);
  }

  async addProject(input: RemoteWorkspaceAddProject, signal: AbortSignal) {
    return RemoteWorkspaceSelectionSchema.parse(await this.post('/projects', input, signal));
  }

  async check(project: string, signal: AbortSignal, agentId?: string) {
    return RemoteWorkspaceCheckSchema.parse(
      await this.post('/check', { project, ...(agentId ? { agentId } : {}) }, signal),
    );
  }

  async create(input: RemoteWorkspaceSession, signal: AbortSignal) {
    return RemoteWorkspaceReceiptSchema.parse(await this.post('/sessions', input, signal));
  }

  private post(path: string, body: { project: string }, signal: AbortSignal) {
    return this.http.json(path, { method: 'POST', body, signal, timeout: REMOTE_WORKSPACE_TIMEOUT_MS }, (response) =>
      CloudHttp.problem(response, 'cloud.workspace.problems.unconfirmed'),
    );
  }
}
