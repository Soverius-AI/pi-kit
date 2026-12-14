import { Inject, Injectable } from '@nestjs/common';
import {
  CloudDirectorySchema,
  RemoteThreadIdSchema,
  type CloudDirectory,
  type RemoteCloud,
  type RemoteTeamDetail,
} from '@pi-kit/remote-protocol';
import { TeamHosts } from '../teams/team-hosts.service';
import { TeamsService } from '../teams/teams.service';
import { HostConnectionsService } from './host-connections.service';

@Injectable()
export class FleetService {
  constructor(
    @Inject(TeamsService) private readonly teams: TeamsService,
    @Inject(TeamHosts) private readonly hosts: TeamHosts,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
  ) {}

  async inventory(identity: { subject: string; personal: boolean; canCreateTeam: boolean }): Promise<RemoteCloud> {
    const { teams, hosts } = await this.teams.inventory(identity.subject);
    const remotes = hosts.map((host) => {
      const overview = this.connections.snapshot(host.id);
      const threads = overview.state === 'online' ? overview.threads : [];
      return {
        ...host,
        connected: overview.state === 'online',
        canControl: overview.state === 'online' ? overview.canControl : undefined,
        workspace: overview.state === 'online' ? overview.workspace : undefined,
        hasWorkbenchProjects:
          overview.state === 'online' &&
          overview.canOpenWorkbench &&
          [...threads, ...(overview.archivedThreads ?? [])].some((t) => t.project)
            ? (true as const)
            : undefined,
        running: threads.filter(({ activity }) => activity === 'running').length,
        waiting: threads.filter(({ activity }) => activity === 'waiting'),
      };
    });
    return {
      subject: identity.subject,
      personal: identity.personal,
      canCreateTeam: identity.canCreateTeam,
      teams,
      remotes,
    };
  }

  async directory(subject: string): Promise<CloudDirectory> {
    const { teams, hosts } = await this.teams.inventory(subject);
    const names = new Map(teams.map((team) => [team.id, team.name]));
    return CloudDirectorySchema.parse(
      hosts.flatMap(({ id, name, teamId }) => {
        const teamName = names.get(teamId);
        if (!teamName) return [];
        const overview = this.connections.snapshot(id);
        return [
          {
            team: teamId,
            teamName,
            host: id,
            name,
            connected: overview.state === 'online',
            threads:
              overview.state === 'online'
                ? overview.threads.filter((t) => RemoteThreadIdSchema.safeParse(t.id).success)
                : [],
          },
        ];
      }),
    );
  }

  async detail(id: string, subject: string): Promise<RemoteTeamDetail> {
    const detail = await this.teams.detail(id, subject);
    return {
      ...detail,
      remotes: detail.remotes.map((host) => {
        const overview = this.connections.snapshot(host.id);
        return overview.state === 'online'
          ? { ...host, connected: true, canControl: overview.canControl, workspace: overview.workspace }
          : { ...host, connected: false };
      }),
    };
  }

  async deleteTeam(id: string, actor: string, name: string): Promise<void> {
    for (const host of await this.teams.deleteTeam(id, actor, name)) this.connections.disconnect(host);
  }

  enroll(teamId: string, actor: string, name: string) {
    return this.hosts.enroll(teamId, actor, name);
  }

  async revoke(id: string, actor: string, host: string): Promise<void> {
    if (await this.hosts.revoke(id, actor, host)) this.connections.revoke(host);
  }
}
