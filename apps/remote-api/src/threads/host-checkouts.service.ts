import { Inject, Injectable } from '@nestjs/common';
import type { RemoteHostResult, WorkspaceCloneId, WorkspaceCloneRequest } from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { GitCredentialsService } from '../credentials/git-credentials.service';
import { HostConnectionsService } from '../hosts/host-connections.service';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { AuthorizedDispatch, type DispatchNeed, type TeamHostAccess } from './authorized-dispatch.service';

@Injectable()
export class HostCheckoutsService {
  constructor(
    @Inject(AuthorizedDispatch) private readonly dispatch: AuthorizedDispatch,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
    @Inject(GitCredentialsService) private readonly credentials: GitCredentialsService,
  ) {}

  async start(host: string, auth: CloudCredentials, input: WorkspaceCloneRequest) {
    const access = await this.dispatch.openTeamHost(host, auth, this.need(input.project, true));
    const id = this.operation(access, input);
    let origin = '';
    let token = input.token;
    const result = await this.dispatch.run(access, {
      audit: {
        action: 'workspace.checkout.requested',
        target: `${host}/${input.project}/${input.repository}/${id}`,
      },
      prepare: async () => {
        origin = this.credentials.gitOrigin();
        this.verifyOrigin(host, origin);
        if (input.useSavedToken)
          token = await this.credentials.checkoutToken(access.teamId, access.actor, input.repository, origin);
      },
      send: () => {
        this.verifyOrigin(host, origin);
        return this.connections.dispatch(host, {
          type: 'workspaceClone',
          origin,
          input: { project: input.project, repository: input.repository, operationId: id, token },
        });
      },
    });
    return this.state(result);
  }

  async progress(host: string, auth: CloudCredentials, input: WorkspaceCloneId) {
    const access = await this.dispatch.openTeamHost(host, auth, this.need(input.project, false));
    const result = await this.dispatch.run(access, {
      send: () =>
        this.connections.dispatch(host, {
          type: 'workspaceCloneStatus',
          input: { project: input.project, operationId: this.operation(access, input) },
        }),
    });
    return this.state(result);
  }

  private operation(access: TeamHostAccess, input: WorkspaceCloneId): string {
    return Digest.uuid([access.teamId, access.actor, access.host, input.project, input.operationId]);
  }

  private need(project: string, write: boolean): DispatchNeed & { write: boolean } {
    return {
      role: 'owner',
      write,
      refusal: {
        code: 'thread.checkout-owner-required',
        message: 'Only the workspace team owner can clone a repository.',
      },
      ready: (overview) => {
        if (overview.state !== 'online') throw CloudProblem.conflict('host.offline', 'This workspace is offline.');
        if (!overview.canControl || !overview.workspace?.cloneProjects)
          throw CloudProblem.conflict('host.checkout-unsupported', 'This workspace does not support Cloud checkout.');
        const { cloneProjects, projects } = overview.workspace;
        if (!cloneProjects.includes(project) && !projects.includes(project))
          throw CloudProblem.conflict('host.project-not-approved', 'This project is not approved on the workspace.');
      },
    };
  }

  private verifyOrigin(host: string, origin: string): void {
    const overview = this.connections.snapshot(host);
    if (overview.state !== 'online' || overview.workspace?.cloneOrigin !== origin)
      throw CloudProblem.conflict(
        'host.checkout-origin-mismatch',
        'This workspace must use the GitHub origin configured for Cloud checkout.',
      );
  }

  private state(result: RemoteHostResult) {
    if (result.status === 'workspaceCloneState') return result.progress;
    throw result.status === 'rejected'
      ? CloudProblem.conflict('thread.host-rejected', result.message)
      : CloudProblem.conflict('thread.checkout-unconfirmed', 'The workspace did not confirm the checkout.');
  }
}
