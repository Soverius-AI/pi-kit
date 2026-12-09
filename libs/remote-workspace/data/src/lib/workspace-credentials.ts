import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { WorkspaceRepositoryTokensSchema, type WorkspaceRepositoryTokenInput } from '@pi-kit/remote-protocol';

export class WorkspaceCredentialsApi {
  private readonly http: CloudHttp;

  constructor(team: string) {
    this.http = CloudHttp.team(team, '/repository-tokens');
  }

  async list(signal: AbortSignal) {
    return WorkspaceRepositoryTokensSchema.parse(
      await this.http.json('', { signal }, (response) =>
        CloudHttp.problem(response, 'cloud.workspace.repositoryTokens.load'),
      ),
    );
  }

  async save(body: WorkspaceRepositoryTokenInput, signal: AbortSignal): Promise<void> {
    await this.http.json('', { method: 'PUT', body, signal }, (response) =>
      CloudHttp.problem(response, 'cloud.workspace.repositoryTokens.save'),
    );
  }

  async remove(repository: string, signal: AbortSignal): Promise<void> {
    await this.http.json(`?repository=${encodeURIComponent(repository)}`, { method: 'DELETE', signal }, (response) =>
      CloudHttp.problem(response, 'cloud.workspace.repositoryTokens.remove'),
    );
  }
}
