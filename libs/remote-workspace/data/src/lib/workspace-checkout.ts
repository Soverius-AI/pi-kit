import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { WorkspaceCloneStateSchema, type WorkspaceCloneId, type WorkspaceCloneRequest } from '@pi-kit/remote-protocol';

export class WorkspaceCheckoutApi {
  private readonly http: CloudHttp;

  constructor(host: string) {
    this.http = new CloudHttp(`/hosts/${encodeURIComponent(host)}/workspace/checkout`);
  }

  async start(body: WorkspaceCloneRequest, signal: AbortSignal) {
    return WorkspaceCloneStateSchema.parse(
      await this.http.json('', { method: 'POST', body, signal, timeout: 15_000 }, (response) =>
        CloudHttp.problem(response, 'cloud.workspace.checkout.unconfirmed'),
      ),
    );
  }

  async progress({ project, operationId }: WorkspaceCloneId, signal: AbortSignal) {
    return WorkspaceCloneStateSchema.parse(
      await this.http.json(
        `/${encodeURIComponent(operationId)}?project=${encodeURIComponent(project)}`,
        { signal, timeout: 15_000 },
        (response) => CloudHttp.problem(response, 'cloud.workspace.checkout.progress'),
      ),
    );
  }
}
