import {
  RemoteTeamInvitePreviewSchema,
  RemoteTeamInviteListSchema,
  type RemoteTeamInviteRequest,
} from '@pi-kit/remote-protocol';
import { CloudHttp } from '@pi-kit/remote-cloud-http';

export class CloudInvitationsApi {
  private readonly root = new CloudHttp();

  async list(team: string, signal: AbortSignal) {
    return RemoteTeamInviteListSchema.parse(await CloudHttp.team(team).json('/invitations', { signal }, this.problem));
  }

  async send(team: string, body: RemoteTeamInviteRequest): Promise<void> {
    await CloudHttp.team(team).json('/invitations', { method: 'POST', body, timeout: 30_000 }, this.problem);
  }

  async resend(team: string, id: string): Promise<void> {
    await CloudHttp.team(team).json(
      `/invitations/${encodeURIComponent(id)}/resend`,
      { method: 'POST', timeout: 30_000 },
      this.problem,
    );
  }

  async revoke(team: string, id: string): Promise<void> {
    await CloudHttp.team(team).json(`/invitations/${encodeURIComponent(id)}`, { method: 'DELETE' }, this.problem);
  }

  async review(token: string, accept: boolean, signal?: AbortSignal) {
    const path = accept ? '/invitations/accept' : '/invitations/preview';
    return RemoteTeamInvitePreviewSchema.parse(
      await this.root.json(path, { method: 'POST', body: { token }, signal }, this.problem),
    );
  }

  private problem(response: Response) {
    return CloudHttp.problem(response, 'cloud.teams.invitations.problems.open');
  }
}
