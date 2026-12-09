import { Inject, Injectable } from '@nestjs/common';
import type { RemoteTeamRole } from '@pi-kit/remote-protocol';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { CloudAccountsService } from '../identity/cloud-accounts.service';
import { OwnerSuccession, type SuccessionDecision } from './owner-succession';
import { TeamAccess } from './team-access.service';
import { TeamAuditRepository } from './team-audit.repository';
import { TeamAudit } from './team-audit.service';
import { TeamRepository, type MemberRole } from './team.repository';

export type TeamMember = { subject: string; role: RemoteTeamRole; email?: string; name?: string };

@Injectable()
export class TeamMembership {
  static readonly LIMIT = 50;

  constructor(
    @Inject(TeamRepository) private readonly teams: TeamRepository,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(CloudAccountsService) private readonly accounts: CloudAccountsService,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  static async handOver(
    tx: CloudTransaction,
    { teamId, from, to, actor, action }: { teamId: string; from: string; to: string; actor: string; action: string },
  ): Promise<void> {
    if (!(await TeamRepository.handOver(tx, { teamId, from, to })))
      throw new Error('The team ownership changed during the handover.');
    await TeamAuditRepository.write(tx, { teamId, actor, action, target: to });
  }

  async members(teamId: string): Promise<TeamMember[]> {
    const roles = await this.teams.memberRoles(teamId);
    const profiles = await this.accounts.profiles(roles.map(({ subject }) => subject));
    const rank = new Map(roles.map(({ subject, role }, index) => [subject, { role, index }]));
    const order = [...new Set(roles.map(({ role }) => role))];
    return profiles
      .flatMap((profile) => {
        const member = rank.get(profile.subject);
        return member ? [{ ...profile, role: member.role }] : [];
      })
      .sort((left, right) => order.indexOf(left.role) - order.indexOf(right.role));
  }

  async createTeam(id: string, name: string, owner: string): Promise<boolean> {
    return this.database.transaction(async (tx) => {
      await this.teams.lockMemberships(tx, owner);
      if (!(await this.canJoin(tx, owner))) return false;
      await this.teams.insertTeam(tx, id, name);
      await this.teams.insertMember(tx, id, owner, 'owner');
      await this.audit.record(id, owner, 'team.created', id, tx);
      return true;
    });
  }

  async lockForJoin(tx: CloudTransaction, teamId: string, subject: string): Promise<boolean> {
    await this.teams.lockMemberships(tx, subject);
    return TeamRepository.lockTeams(tx, teamId);
  }

  async join(tx: CloudTransaction, teamId: string, subject: string, role: MemberRole): Promise<boolean> {
    if (!(await this.canJoin(tx, subject))) return false;
    await this.teams.insertMember(tx, teamId, subject, role);
    return true;
  }

  async saveMember(teamId: string, actor: string, subject: string, role: MemberRole): Promise<boolean> {
    return this.database.transaction(async (tx) => {
      if (!(await this.access.lockOwned(tx, teamId, actor))) return false;
      if (!(await this.teams.changeRole(tx, teamId, subject, role))) return false;
      await this.audit.record(teamId, actor, 'member.saved', subject, tx);
      return true;
    });
  }

  async removeMember(teamId: string, actor: string, subject: string): Promise<boolean> {
    return this.database.transaction(async (tx) => {
      if (!(await this.access.lockOwned(tx, teamId, actor))) return false;
      if (!(await this.teams.deleteMember(tx, teamId, subject))) return false;
      await this.audit.record(teamId, actor, 'member.removed', subject, tx);
      return true;
    });
  }

  async transferOwner(teamId: string, actor: string, recipient: string): Promise<SuccessionDecision | 'missing'> {
    return this.database.transaction(async (tx) => {
      const state = await TeamRepository.readSuccession(tx, teamId, [actor, recipient]);
      if (!state) return 'missing';
      const decision = OwnerSuccession.decideTransfer(actor, recipient, state);
      if (decision === 'transfer') {
        await TeamMembership.handOver(tx, {
          teamId,
          from: actor,
          to: recipient,
          actor,
          action: OwnerSuccession.TRANSFERRED,
        });
      }
      return decision;
    });
  }

  async moveMember(from: string, to: string, actor: string, subject: string, role: MemberRole): Promise<boolean> {
    return this.database.transaction(async (tx) => {
      await this.teams.lockMemberships(tx, subject);
      if (!(await TeamRepository.lockTeams(tx, from, to))) return false;
      if (!(await this.teams.isOwner(tx, from, actor)) || !(await this.teams.isOwner(tx, to, actor))) return false;
      if (!(await this.teams.lockMember(tx, from, subject)) || !(await this.teams.saveMember(tx, to, subject, role)))
        return false;
      await this.teams.deleteMember(tx, from, subject);
      await this.audit.record(from, actor, 'member.moved.out', subject, tx);
      await this.audit.record(to, actor, 'member.moved.in', subject, tx);
      return true;
    });
  }

  private async canJoin(tx: CloudTransaction, subject: string): Promise<boolean> {
    return (await this.teams.membershipCount(tx, subject)) < TeamMembership.LIMIT;
  }
}
