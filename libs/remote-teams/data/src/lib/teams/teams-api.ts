import { CloudHttp, CloudRequestError } from '@pi-kit/remote-cloud-http';
import {
  RemoteCloudSchema,
  RemoteTeamDetailSchema,
  RemoteTeamSchema,
  type RemoteCloud,
  type RemoteHostPolicy,
  type RemoteMemberRole,
  type RemoteSkillInstall,
  type RemoteTeamDetail,
} from '@pi-kit/remote-protocol';

export class CloudTeamsApi {
  private static readonly problems: ReadonlyMap<number, string> = new Map([
    [401, 'cloud.teams.problems.sessionExpired'],
    [403, 'cloud.teams.problems.forbidden'],
    [404, 'cloud.teams.problems.unavailable'],
    [409, 'cloud.teams.problems.conflict'],
  ]);
  private readonly root = new CloudHttp();

  async account(signal: AbortSignal): Promise<RemoteCloud> {
    return RemoteCloudSchema.parse(await this.root.json('', { signal }, CloudTeamsApi.problem));
  }

  async team(id: string, signal: AbortSignal): Promise<RemoteTeamDetail> {
    return RemoteTeamDetailSchema.parse(await CloudHttp.team(id).json('', { signal }, CloudTeamsApi.problem));
  }

  async createTeam(name: string, signal: AbortSignal): Promise<RemoteCloud['teams'][number]> {
    return RemoteTeamSchema.parse(
      await this.root.json('/teams', { signal, method: 'POST', body: { name } }, CloudTeamsApi.problem),
    );
  }

  async deleteTeam(team: string, name: string, signal: AbortSignal): Promise<void> {
    await CloudHttp.team(team).json('', { signal, method: 'DELETE', body: { name } }, CloudTeamsApi.problem);
  }

  async removeComputer(team: string, host: string, signal: AbortSignal): Promise<void> {
    await this.remove(team, '/remotes/' + encodeURIComponent(host), signal);
  }

  async saveMember(team: string, subject: string, role: RemoteMemberRole, signal: AbortSignal): Promise<void> {
    await CloudHttp.team(team).json(
      '/members',
      { signal, method: 'PUT', body: { subject, role } },
      CloudTeamsApi.problem,
    );
  }

  async moveMember(
    team: string,
    member: { subject: string; role: RemoteMemberRole; destination: string },
    signal: AbortSignal,
  ): Promise<void> {
    await CloudHttp.team(team).json('/members/move', { signal, method: 'POST', body: member }, CloudTeamsApi.problem);
  }

  async removeMember(team: string, subject: string, signal: AbortSignal): Promise<void> {
    await this.remove(team, '/members/' + encodeURIComponent(subject), signal);
  }

  async transferOwnership(team: string, subject: string, signal: AbortSignal): Promise<void> {
    await CloudHttp.team(team).json('/owner', { signal, method: 'POST', body: { subject } }, CloudTeamsApi.problem);
  }

  async replaceSkills(team: string, skills: readonly string[], signal: AbortSignal): Promise<void> {
    await CloudHttp.team(team).json('/skills', { signal, method: 'PATCH', body: { skills } }, CloudTeamsApi.problem);
  }

  async saveSkillInstall(team: string, install: RemoteSkillInstall, signal: AbortSignal): Promise<void> {
    await CloudHttp.team(team).json('/skill-installs', { signal, method: 'PUT', body: install }, CloudTeamsApi.problem);
  }

  async removeSkillInstall(team: string, name: string, signal: AbortSignal): Promise<void> {
    await this.remove(team, '/skill-installs/' + encodeURIComponent(name), signal);
  }

  async setProviderKey(team: string, provider: string, value: string, signal: AbortSignal): Promise<void> {
    await CloudHttp.team(team).json(
      '/keys/' + encodeURIComponent(provider),
      { signal, method: 'PUT', body: { value } },
      CloudTeamsApi.problem,
    );
  }

  async removeProviderKey(team: string, provider: string, signal: AbortSignal): Promise<void> {
    await this.remove(team, '/keys/' + encodeURIComponent(provider), signal);
  }

  async setHostPolicy(team: string, policy: RemoteHostPolicy, signal: AbortSignal): Promise<void> {
    await CloudHttp.team(team).json('/host-policy', { signal, method: 'PUT', body: policy }, CloudTeamsApi.problem);
  }

  private async remove(team: string, path: string, signal: AbortSignal): Promise<void> {
    await CloudHttp.team(team).json(path, { signal, method: 'DELETE' }, CloudTeamsApi.problem);
  }

  private static problem({ status }: Response): CloudRequestError {
    return new CloudRequestError(status, {
      key: CloudTeamsApi.problems.get(status) ?? 'cloud.teams.problems.rejected',
    });
  }
}
