import { Inject, Injectable } from '@nestjs/common';
import { CloudProblem } from '../app/cloud-problem';
import type { CloudTransaction } from '../database/cloud-database';
import { TeamHostRepository } from './team-host.repository';
import { TeamRepository, type Membership } from './team.repository';

@Injectable()
export class TeamAccess {
  constructor(
    @Inject(TeamRepository) private readonly teams: TeamRepository,
    @Inject(TeamHostRepository) private readonly hosts: TeamHostRepository,
  ) {}

  membership(teamId: string, subject: string): Promise<Membership | undefined> {
    return this.teams.membership(teamId, subject);
  }

  hostAccess(hostId: string, subject: string) {
    return this.hosts.hostAccess(hostId, subject);
  }

  async requireMembership(teamId: string, subject: string): Promise<Membership> {
    const membership = await this.teams.membership(teamId, subject);
    if (!membership) throw CloudProblem.notFound('team.not-found');
    return membership;
  }

  async requireOwnership(teamId: string, subject: string): Promise<Membership> {
    const membership = await this.requireMembership(teamId, subject);
    if (membership.role !== 'owner') throw CloudProblem.forbidden('team.owner-required');
    return membership;
  }

  async lockOwned(tx: CloudTransaction, teamId: string, actor: string): Promise<boolean> {
    return (await TeamRepository.lockTeams(tx, teamId)) && (await this.teams.isOwner(tx, teamId, actor));
  }

  async requireOwner(tx: CloudTransaction, teamId: string, actor: string): Promise<Membership> {
    const locked = await TeamRepository.lockTeams(tx, teamId);
    const membership = locked ? await this.teams.membership(teamId, actor, tx) : undefined;
    if (!membership) throw CloudProblem.notFound('team.not-found');
    if (membership.role !== 'owner') throw CloudProblem.forbidden('team.owner-required');
    return membership;
  }
}
