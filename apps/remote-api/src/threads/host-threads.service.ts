import { Inject, Injectable } from '@nestjs/common';
import type { RemoteWorkspaceAddProject, RemoteWorkspaceSession } from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { HostConnectionsService } from '../hosts/host-connections.service';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { TeamPolicyService } from '../teams/team-policy.service';
import { AuthorizedDispatch, type DispatchNeed } from './authorized-dispatch.service';

@Injectable()
export class HostThreadsService {
  constructor(
    @Inject(AuthorizedDispatch) private readonly dispatch: AuthorizedDispatch,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
    @Inject(TeamPolicyService) private readonly policies: TeamPolicyService,
  ) {}

  async check(host: string, auth: CloudCredentials, project: string) {
    const access = await this.dispatch.openTeamHost(host, auth, this.need(project));
    const policy = await this.policies.get(access.teamId, undefined, host);
    const result = await this.dispatch.run(access, {
      send: () => this.connections.dispatch(host, { type: 'workspaceCheck', project }, policy),
    });
    if (result.status !== 'workspaceCheck') throw this.failure(result);
    return result.check;
  }

  async create(host: string, auth: CloudCredentials, input: RemoteWorkspaceSession) {
    const access = await this.dispatch.openTeamHost(host, auth, this.need(input.project));
    const id = Digest.uuid([access.teamId, host, access.actor, input.project, input.title, input.operationId]);
    const policy = await this.policies.get(access.teamId, undefined, host);
    return this.dispatch.run(access, {
      audit: {
        action: 'workspace.session.requested',
        target: `${host}/${id}`,
        result: () => ({ action: 'workspace.session.created', target: `${host}/${id}` }),
      },
      send: async () => {
        const result = await this.connections.dispatch(
          host,
          { type: 'workspaceCreate', input: { ...input, operationId: id } },
          policy,
        );
        if (result.status !== 'workspaceCreated' || result.receipt.thread !== id) throw this.failure(result);
        return result.receipt;
      },
    });
  }

  async addProject(host: string, auth: CloudCredentials, input: RemoteWorkspaceAddProject) {
    const { project, empty } = input;
    const access = await this.dispatch.openTeamHost(host, auth, this.need());
    const overview = this.connections.snapshot(host);
    if (empty && !(overview.state === 'online' && overview.workspace?.canCreateEmptyProjects))
      throw CloudProblem.conflict(
        'host.empty-project-unsupported',
        'Update pi-kit on this workspace to create an empty project.',
      );
    return this.dispatch.run(access, {
      audit: {
        action: 'workspace.project.requested',
        target: `${host}/${project}`,
        result: () => ({ action: 'workspace.project.added', target: `${host}/${project}` }),
      },
      send: async () => {
        const result = await this.connections.dispatch(host, { type: 'workspaceAddProject', ...input });
        if (result.status !== 'workspaceProjectAdded' || result.project !== project) throw this.failure(result);
        return { project };
      },
    });
  }

  private need(project?: string): DispatchNeed & { write: true } {
    return {
      role: 'operator',
      write: true,
      refusal: { code: 'thread.session-role', message: 'Your current team role does not allow starting sessions.' },
      ready: (overview, grant) => {
        if (!project && grant?.role !== 'owner')
          throw CloudProblem.forbidden('thread.project-owner-required', 'Only the team owner can add projects.');
        if (overview.state !== 'online') throw CloudProblem.conflict('host.offline', 'This workspace is offline.');
        if (!overview.canControl) throw CloudProblem.conflict('host.read-only', 'This workspace is read-only.');
        if (!project && !overview.workspace?.canAddProjects)
          throw CloudProblem.conflict(
            'host.projects-unsupported',
            'This workspace does not support adding projects from Cloud.',
          );
        if (project && !overview.workspace?.projects.includes(project))
          throw CloudProblem.conflict('host.project-unavailable', 'This project is not available on the workspace.');
      },
    };
  }

  private failure(result: { status: string; message?: string }) {
    return result.message !== undefined
      ? CloudProblem.conflict('thread.host-rejected', result.message)
      : CloudProblem.conflict('host.unconfirmed', 'The workspace did not confirm the request.');
  }
}
