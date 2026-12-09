import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RemoteHostPolicy, RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { CloudProblem } from '../app/cloud-problem';
import { HostPolicy } from './host-policy';
import { TeamAccess } from './team-access.service';
import { TeamMembersService } from './team-members.service';
import { TeamMembership } from './team-membership.service';
import { TeamPolicyService } from './team-policy.service';
import { TeamAuditRepository } from './team-audit.repository';
import { TeamHostRepository } from './team-host.repository';
import { TeamPolicyRepository } from './team-policy.repository';
import { TeamRepository, type MemberRole } from './team.repository';

type MemberChange = { subject: string; role: MemberRole };

@Injectable()
export class TeamsService {
  private readonly logger = new Logger(TeamsService.name);

  constructor(
    @Inject(TeamRepository) private readonly teams: TeamRepository,
    @Inject(TeamHostRepository) private readonly hosts: TeamHostRepository,
    @Inject(TeamPolicyRepository) private readonly settings: TeamPolicyRepository,
    @Inject(TeamAuditRepository) private readonly audit: TeamAuditRepository,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamMembership) private readonly membership: TeamMembership,
    @Inject(TeamPolicyService) private readonly policies: TeamPolicyService,
    @Inject(TeamMembersService) private readonly members: TeamMembersService,
  ) {}

  async inventory(subject: string) {
    const [teams, hosts] = await Promise.all([this.teams.teams(subject), this.hosts.visibleHosts(subject)]);
    const visible = new Set(teams.map(({ teamId }) => teamId));
    return {
      teams: teams.map(({ teamId: id, name, role }) => ({ id, name, role })),
      hosts: hosts
        .filter(({ teamId }) => visible.has(teamId))
        .map(({ revision, appliedRevision, confirmedAt, ...host }) => ({
          ...host,
          policyState: HostPolicy.state({ revision, appliedRevision, confirmedAt }, Date.now()),
        })),
    };
  }

  async detail(id: string, subject: string) {
    const { role, name } = await this.access.requireMembership(id, subject);
    const [hosts, members, skillPolicy, providers, hostPolicy] = await Promise.all([
      this.hosts.hosts(id),
      role === 'owner' ? this.membership.members(id) : [],
      this.settings.skillPolicy(id),
      this.settings.keyProviders(id),
      this.settings.hostPolicy(id),
    ]);
    const current = await this.access.requireMembership(id, subject);
    return {
      id,
      role: current.role,
      name,
      members: current.role === 'owner' ? members : [],
      ...skillPolicy,
      providers,
      hostPolicy,
      remotes: hosts.map(({ id, name, ...record }) => ({
        id,
        name,
        policyState: HostPolicy.state(record, Date.now()),
      })),
    };
  }

  async create(name: string, subject: string) {
    const id = randomUUID();
    if (!(await this.membership.createTeam(id, name, subject)))
      throw CloudProblem.unavailable('team.membership-limit', 'Too many team memberships.');
    return { id, name, role: 'owner' as const };
  }

  async deleteTeam(id: string, actor: string, name: string): Promise<string[]> {
    await this.access.requireOwnership(id, actor);
    const hosts = await this.teams.deleteTeam(id, actor, name);
    if (!hosts) throw CloudProblem.conflict('team.changed', 'The team changed. Open it again before deleting it.');
    this.members.changed(id);
    this.logger.log({ action: 'team.deleted', teamId: id, actor });
    return hosts;
  }

  async setMember(id: string, actor: string, target: MemberChange): Promise<void> {
    await this.access.requireOwnership(id, actor);
    if (!(await this.membership.saveMember(id, actor, target.subject, target.role)))
      throw CloudProblem.conflict(
        'team.member-role-fixed',
        'Only an existing viewer or operator can change roles here.',
      );
    this.members.changed(id, target.subject);
  }

  async moveMember(
    id: string,
    actor: string,
    { subject, role, destination }: MemberChange & { destination: string },
  ): Promise<void> {
    if (id === destination)
      throw CloudProblem.badRequest('team.move-same-team', 'Choose a different destination team.');
    await this.access.requireOwnership(id, actor);
    await this.access.requireOwnership(destination, actor);
    if (!(await this.membership.moveMember(id, destination, actor, subject, role)))
      throw CloudProblem.conflict('team.member-not-movable', 'This member cannot be moved between these teams.');
    this.members.changed(id, subject);
    this.members.changed(destination, subject);
  }

  async transferOwnership(id: string, actor: string, recipient: string): Promise<void> {
    await this.access.requireMembership(id, actor);
    if (actor === recipient)
      throw CloudProblem.badRequest('team.owner-same-person', 'Choose another member as the new owner.');
    const outcome = await this.membership.transferOwner(id, actor, recipient);
    switch (outcome) {
      case 'transfer':
        this.members.changed(id, actor);
        this.members.changed(id, recipient);
        return;
      case 'unchanged':
        return;
      case 'not-member':
        throw CloudProblem.conflict(
          'team.owner-not-member',
          'Add this person to the team before making them its owner.',
        );
      case 'conflict':
        throw CloudProblem.conflict('team.owner-changed', 'The team ownership changed. Reload the team and try again.');
      case 'same-person':
        throw CloudProblem.badRequest('team.owner-same-person', 'Choose another member as the new owner.');
      case 'forbidden':
        throw CloudProblem.forbidden('team.owner-required');
      case 'missing':
        throw CloudProblem.notFound('team.not-found');
    }
  }

  async removeMember(id: string, actor: string, subject: string): Promise<void> {
    await this.access.requireOwnership(id, actor);
    if (!(await this.membership.removeMember(id, actor, subject))) throw CloudProblem.notFound('team.member-not-found');
    this.members.changed(id, subject);
  }

  async setSkills(id: string, actor: string, skills: string[]): Promise<void> {
    await this.access.requireOwnership(id, actor);
    if ((await this.policies.changeSkills(id, actor, { names: skills })) === 'limit') throw this.skillLimit();
  }

  async setSkillInstall(id: string, actor: string, install: RemoteSkillInstall): Promise<void> {
    await this.access.requireOwnership(id, actor);
    if ((await this.policies.changeSkills(id, actor, { install })) === 'limit') throw this.skillLimit();
  }

  async removeSkillInstall(id: string, actor: string, name: string): Promise<void> {
    await this.access.requireOwnership(id, actor);
    await this.policies.changeSkills(id, actor, { remove: name });
  }

  async setKey(id: string, actor: string, provider: string, value: string): Promise<void> {
    await this.access.requireOwnership(id, actor);
    await this.policies.setKey(id, actor, provider, value);
  }

  async removeKey(id: string, actor: string, provider: string): Promise<void> {
    await this.access.requireOwnership(id, actor);
    await this.policies.dropKey(id, actor, provider);
  }

  async rewrapKeys(id: string, actor: string) {
    await this.access.requireOwnership(id, actor);
    return this.policies.rewrap(id, actor);
  }

  async recentAudit(id: string, actor: string, before?: string) {
    await this.access.requireOwnership(id, actor);
    const rows = await this.audit.recent(id, before);
    return {
      entries: rows
        .slice(0, TeamAuditRepository.PAGE)
        .map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() })),
      next: rows.length > TeamAuditRepository.PAGE ? rows[TeamAuditRepository.PAGE - 1].id : null,
    };
  }

  async setHostPolicy(id: string, actor: string, policy: RemoteHostPolicy): Promise<void> {
    await this.access.requireOwnership(id, actor);
    await this.policies.setHostPolicy(id, actor, policy);
  }

  private skillLimit() {
    return CloudProblem.badRequest('team.skill-limit', 'A team can require up to 12 skills.');
  }
}
