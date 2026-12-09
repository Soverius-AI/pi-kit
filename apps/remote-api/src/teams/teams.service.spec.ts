import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { TeamAccess } from './team-access.service';
import type { TeamMembership } from './team-membership.service';
import type { SuccessionDecision } from './owner-succession';
import { TeamMembersService } from './team-members.service';
import type { TeamPolicyService } from './team-policy.service';
import type { TeamAuditRepository } from './team-audit.repository';
import type { TeamHostRepository } from './team-host.repository';
import type { TeamPolicyRepository } from './team-policy.repository';
import type { TeamRepository } from './team.repository';
import { TeamsService } from './teams.service';

const TEAM = '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01';

function service(outcome: SuccessionDecision | 'missing', member = true) {
  const repository = {
    membership: vi.fn(async () => (member ? { teamId: TEAM, name: 'Team', role: 'owner' } : undefined)),
    transferOwner: vi.fn(async () => outcome),
    saveMember: vi.fn(async () => false),
  } as unknown as TeamRepository & { transferOwner: ReturnType<typeof vi.fn> };
  const members = new TeamMembersService();
  const changed = vi.fn();
  members.subscribe(changed);
  return {
    teams: new TeamsService(
      repository,
      {} as TeamHostRepository,
      {} as TeamPolicyRepository,
      {} as TeamAuditRepository,
      new TeamAccess(repository, {} as TeamHostRepository),
      repository as unknown as TeamMembership,
      {} as TeamPolicyService,
      members,
    ),
    repository,
    changed,
  };
}

describe('team ownership transfer', () => {
  it('ends the live grants of both people after a handover', async () => {
    const { teams, repository, changed } = service('transfer');
    await teams.transferOwnership(TEAM, 'alice', 'bob');
    expect(repository.transferOwner).toHaveBeenCalledWith(TEAM, 'alice', 'bob');
    expect(changed.mock.calls).toEqual([
      [TEAM, 'alice'],
      [TEAM, 'bob'],
    ]);
  });

  it('accepts a retry of the same handover without touching live grants', async () => {
    const { teams, changed } = service('unchanged');
    await expect(teams.transferOwnership(TEAM, 'alice', 'bob')).resolves.toBeUndefined();
    expect(changed).not.toHaveBeenCalled();
  });

  it('maps refused handovers to stable errors', async () => {
    const cases: [SuccessionDecision | 'missing', unknown][] = [
      ['not-member', ConflictException],
      ['conflict', ConflictException],
      ['forbidden', ForbiddenException],
      ['missing', NotFoundException],
      ['same-person', BadRequestException],
    ];
    for (const [outcome, error] of cases) {
      const { teams, changed } = service(outcome);
      await expect(teams.transferOwnership(TEAM, 'alice', 'bob')).rejects.toBeInstanceOf(error);
      expect(changed).not.toHaveBeenCalled();
    }
  });

  it('hides the team from non-members and refuses a handover to oneself', async () => {
    const outsider = service('transfer', false);
    await expect(outsider.teams.transferOwnership(TEAM, 'mallory', 'bob')).rejects.toBeInstanceOf(NotFoundException);
    await expect(outsider.teams.transferOwnership(TEAM, 'mallory', 'mallory')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(outsider.repository.transferOwner).not.toHaveBeenCalled();
    const self = service('transfer');
    await expect(self.teams.transferOwnership(TEAM, 'alice', 'alice')).rejects.toBeInstanceOf(BadRequestException);
    expect(self.repository.transferOwner).not.toHaveBeenCalled();
  });

  it('never gives ownership away through a generic member edit', async () => {
    const { teams, changed } = service('transfer');
    await expect(teams.setMember(TEAM, 'alice', { subject: 'alice', role: 'viewer' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(changed).not.toHaveBeenCalled();
  });
});
