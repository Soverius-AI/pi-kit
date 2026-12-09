import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import type { CloudAccountsService } from '../identity/cloud-accounts.service';
import type { TeamMembership } from './team-membership.service';
import { TeamRepository } from './team.repository';
import { TeamsFixture } from './teams.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Team repository', () => {
  let fixture: SchemaTestDatabase;
  let teams: TeamRepository;
  let membership: TeamMembership;
  let accounts: CloudAccountsService;
  let team: string;

  const audit = (id = team) =>
    fixture.seed`select actor, action, target from remote_team_audit where team_id=${id} order by id`;
  const roles = async (id = team) =>
    Object.fromEntries(
      (
        await fixture.seed<{ subject: string; role: string }[]>`
          select subject, role from remote_team_member where team_id=${id} order by subject`
      ).map(({ subject, role }) => [subject, role]),
    );
  const demote: Parameters<SchemaTestDatabase['whileTeamLocked']>[2] = (sql) =>
    sql`update remote_team_member set role='operator' where team_id=${team} and subject='owner-a'`;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    ({ repository: teams, membership, accounts } = new TeamsFixture(await fixture.relay()));
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team, remote_cloud_account, remote_team_deletion cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator', 'viewer-c': 'viewer' });
  });

  describe('memberships', () => {
    it('lists the teams of a person by name without regard to case', async () => {
      const zeta = await fixture.team('zeta', { 'owner-a': 'viewer' });
      const alpha = await fixture.team('Alpha', { 'owner-a': 'operator' });
      await fixture.team('Hidden', { 'operator-b': 'owner' });
      expect(await teams.teams('owner-a')).toEqual([
        { teamId: alpha, name: 'Alpha', role: 'operator' },
        { teamId: team, name: 'Team', role: 'owner' },
        { teamId: zeta, name: 'zeta', role: 'viewer' },
      ]);
      expect(await teams.teams('stranger')).toEqual([]);
    });

    it('orders teams with the same name by id', async () => {
      const twins = [await fixture.team('Team', { 'owner-a': 'viewer' }), team].sort();
      expect((await teams.teams('owner-a')).map(({ teamId }) => teamId)).toEqual(twins);
    });

    it('reads one membership', async () => {
      expect(await teams.membership(team, 'viewer-c')).toEqual({ teamId: team, name: 'Team', role: 'viewer' });
      expect(await teams.membership(team, 'stranger')).toBeUndefined();
      expect(await teams.membership(randomUUID(), 'owner-a')).toBeUndefined();
    });

    it('lists members by role and display name with the account details that exist', async () => {
      await fixture.account('operator-b', 'zed@example.test', 'Zed');
      await fixture.account('viewer-c', 'viewer@example.test');
      await fixture.member(team, 'operator-a', 'operator');
      await fixture.account('operator-a', 'amy@example.test', 'Amy');
      expect(await membership.members(team)).toEqual([
        { subject: 'operator-a', role: 'operator', email: 'amy@example.test', name: 'Amy' },
        { subject: 'operator-b', role: 'operator', email: 'zed@example.test', name: 'Zed' },
        { subject: 'owner-a', role: 'owner' },
        { subject: 'viewer-c', role: 'viewer', email: 'viewer@example.test' },
      ]);
      expect(await membership.members(randomUUID())).toEqual([]);
    });

    it('matches a verified email against the account', async () => {
      await fixture.account('owner-a', 'owner@example.test');
      expect(await accounts.matchesVerifiedEmail('owner-a', 'owner@example.test')).toBe(true);
      expect(await accounts.matchesVerifiedEmail('owner-a', 'other@example.test')).toBe(false);
      expect(await accounts.matchesVerifiedEmail('stranger', 'owner@example.test')).toBe(false);
    });

    it('creates a team with its owner and audits it', async () => {
      const id = randomUUID();
      expect(await membership.createTeam(id, 'Fresh', 'founder')).toBe(true);
      expect(await teams.membership(id, 'founder')).toEqual({ teamId: id, name: 'Fresh', role: 'owner' });
      expect(await audit(id)).toEqual([{ actor: 'founder', action: 'team.created', target: id }]);
    });

    it('refuses the 51st membership of a person', async () => {
      for (let index = 0; index < 49; index++) await fixture.team(`Filler ${index}`, { 'owner-a': 'viewer' });
      const last = randomUUID();
      expect(await membership.createTeam(randomUUID(), 'Blocked', 'owner-a')).toBe(false);
      await fixture.seed`delete from remote_team_member where team_id=${team} and subject='owner-a'`;
      expect(await membership.createTeam(last, 'Fits', 'owner-a')).toBe(true);
      expect(await teams.teams('owner-a')).toHaveLength(50);
      expect(await fixture.seed`select 1 from remote_team where name='Blocked'`).toEqual([]);
    });

    it('lets the owner change and remove viewers and operators only', async () => {
      expect(await membership.saveMember(team, 'owner-a', 'viewer-c', 'operator')).toBe(true);
      expect(await membership.saveMember(team, 'owner-a', 'owner-a', 'viewer')).toBe(false);
      expect(await membership.saveMember(team, 'owner-a', 'stranger', 'viewer')).toBe(false);
      expect(await membership.saveMember(team, 'operator-b', 'viewer-c', 'viewer')).toBe(false);
      expect(await membership.saveMember(randomUUID(), 'owner-a', 'viewer-c', 'viewer')).toBe(false);
      expect(await membership.removeMember(team, 'operator-b', 'viewer-c')).toBe(false);
      expect(await membership.removeMember(team, 'owner-a', 'owner-a')).toBe(false);
      expect(await membership.removeMember(team, 'owner-a', 'stranger')).toBe(false);
      expect(await membership.removeMember(randomUUID(), 'owner-a', 'viewer-c')).toBe(false);
      expect(await membership.removeMember(team, 'owner-a', 'operator-b')).toBe(true);
      expect(await roles()).toEqual({ 'owner-a': 'owner', 'viewer-c': 'operator' });
      expect(await audit()).toEqual([
        { actor: 'owner-a', action: 'member.saved', target: 'viewer-c' },
        { actor: 'owner-a', action: 'member.removed', target: 'operator-b' },
      ]);
    });

    it('rechecks ownership under the team lock before changing members', async () => {
      const saved = await fixture.whileTeamLocked(
        team,
        () => membership.saveMember(team, 'owner-a', 'viewer-c', 'operator'),
        demote,
      );
      expect(saved).toEqual({ status: 'fulfilled', value: false });
      const removed = await fixture.whileTeamLocked(
        team,
        () => membership.removeMember(team, 'owner-a', 'viewer-c'),
        demote,
      );
      expect(removed).toEqual({ status: 'fulfilled', value: false });
      expect(await roles()).toMatchObject({ 'viewer-c': 'viewer' });
    });

    it('moves a member between two teams of the same owner', async () => {
      const other = await fixture.team('Other', { 'owner-a': 'owner', 'viewer-c': 'viewer' });
      expect(await membership.moveMember(team, other, 'owner-a', 'operator-b', 'viewer')).toBe(true);
      expect(await membership.moveMember(team, other, 'owner-a', 'viewer-c', 'operator')).toBe(true);
      expect(await roles()).toEqual({ 'owner-a': 'owner' });
      expect(await roles(other)).toEqual({ 'operator-b': 'viewer', 'owner-a': 'owner', 'viewer-c': 'operator' });
      expect(await audit()).toEqual([
        { actor: 'owner-a', action: 'member.moved.out', target: 'operator-b' },
        { actor: 'owner-a', action: 'member.moved.out', target: 'viewer-c' },
      ]);
      expect(await audit(other)).toEqual([
        { actor: 'owner-a', action: 'member.moved.in', target: 'operator-b' },
        { actor: 'owner-a', action: 'member.moved.in', target: 'viewer-c' },
      ]);
    });

    it('refuses a move it has no authority for', async () => {
      const foreign = await fixture.team('Foreign', { 'operator-b': 'owner', 'owner-a': 'viewer' });
      const mine = await fixture.team('Mine', { 'owner-a': 'owner' });
      expect(await membership.moveMember(team, foreign, 'owner-a', 'viewer-c', 'viewer')).toBe(false);
      expect(await membership.moveMember(foreign, team, 'owner-a', 'operator-b', 'viewer')).toBe(false);
      expect(await membership.moveMember(team, mine, 'owner-a', 'owner-a', 'viewer')).toBe(false);
      expect(await membership.moveMember(team, mine, 'owner-a', 'stranger', 'viewer')).toBe(false);
      expect(await membership.moveMember(team, randomUUID(), 'owner-a', 'viewer-c', 'viewer')).toBe(false);
      expect(await roles()).toEqual({ 'operator-b': 'operator', 'owner-a': 'owner', 'viewer-c': 'viewer' });
      expect(await audit()).toEqual([]);
    });
  });

  describe('ownership', () => {
    it('hands the team over and lets only the former owner repeat it', async () => {
      expect(await membership.transferOwner(team, 'owner-a', 'operator-b')).toBe('transfer');
      expect(await roles()).toEqual({ 'operator-b': 'owner', 'owner-a': 'operator', 'viewer-c': 'viewer' });
      expect(await audit()).toEqual([{ actor: 'owner-a', action: 'owner.transferred', target: 'operator-b' }]);
      expect(await membership.transferOwner(team, 'owner-a', 'operator-b')).toBe('unchanged');
      expect(await membership.transferOwner(team, 'owner-a', 'viewer-c')).toBe('forbidden');
      expect(await membership.transferOwner(team, 'viewer-c', 'operator-b')).toBe('forbidden');
      expect(await audit()).toHaveLength(1);
    });

    it('explains a handover that cannot happen', async () => {
      expect(await membership.transferOwner(team, 'owner-a', 'owner-a')).toBe('same-person');
      expect(await membership.transferOwner(team, 'owner-a', 'stranger')).toBe('not-member');
      expect(await membership.transferOwner(team, 'operator-b', 'viewer-c')).toBe('forbidden');
      expect(await membership.transferOwner(team, 'stranger', 'viewer-c')).toBe('forbidden');
      expect(await membership.transferOwner(randomUUID(), 'owner-a', 'operator-b')).toBe('missing');
      expect(await roles()).toMatchObject({ 'owner-a': 'owner' });
    });

    it('applies one of two concurrent handovers', async () => {
      const outcomes = await Promise.all([
        membership.transferOwner(team, 'owner-a', 'operator-b'),
        membership.transferOwner(team, 'owner-a', 'viewer-c'),
      ]);
      expect([...outcomes].sort()).toEqual(['forbidden', 'transfer']);
      expect(Object.values(await roles()).filter((role) => role === 'owner')).toHaveLength(1);
      expect(await audit()).toHaveLength(1);
    });

    it('deletes a team for its owner by name and returns its hosts', async () => {
      const first = await fixture.host(team, 'One');
      const second = await fixture.host(team, 'Two');
      expect(await teams.deleteTeam(team, 'operator-b', 'Team')).toBeNull();
      expect(await teams.deleteTeam(team, 'owner-a', 'team')).toBeNull();
      expect(await teams.deleteTeam(randomUUID(), 'owner-a', 'Team')).toBeNull();
      expect((await teams.deleteTeam(team, 'owner-a', 'Team'))?.sort()).toEqual([first.id, second.id].sort());
      expect(await teams.membership(team, 'owner-a')).toBeUndefined();
      expect(await fixture.seed`select actor from remote_team_deletion where team_id=${team}`).toEqual([
        { actor: 'owner-a' },
      ]);
      const empty = await fixture.team('Empty', { 'owner-a': 'owner' });
      expect(await teams.deleteTeam(empty, 'owner-a', 'Empty')).toEqual([]);
    });
  });

  it('answers nothing while no team database is configured', async () => {
    const disabled = new TeamRepository(new CloudDatabase(new CloudConfig({})));
    await expect(disabled.teams('owner-a')).rejects.toThrow('Teams are not configured.');
  });
});
