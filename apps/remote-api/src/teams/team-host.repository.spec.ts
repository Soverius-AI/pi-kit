import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { TeamHostRepository } from './team-host.repository';
import type { TeamHosts } from './team-hosts.service';
import type { TeamPolicyService } from './team-policy.service';
import { TeamsFixture } from './teams.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Team host repository', () => {
  let fixture: SchemaTestDatabase;
  let hostRows: TeamHostRepository;
  let hosts: TeamHosts;
  let policies: TeamPolicyService;
  let team: string;

  const install = (name: string) => ({ name, source: `soverius/${name}` }) as RemoteSkillInstall;
  const key = () => randomBytes(32).toString('base64url');
  const audit = (id = team) =>
    fixture.seed`select actor, action, target from remote_team_audit where team_id=${id} order by id`;
  const demote: Parameters<SchemaTestDatabase['whileTeamLocked']>[2] = (sql) =>
    sql`update remote_team_member set role='operator' where team_id=${team} and subject='owner-a'`;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    ({ hostRepository: hostRows, hosts, policies } = new TeamsFixture(await fixture.relay()));
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team, remote_cloud_account, remote_team_deletion cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator', 'viewer-c': 'viewer' });
  });

  it('enrolls and revokes hosts for the owner only', async () => {
    const id = randomUUID();
    const connectorKey = key();
    await expect(hosts.claim(team, 'operator-b', 'Laptop', id, connectorKey)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(hosts.claim(randomUUID(), 'owner-a', 'Laptop', id, connectorKey)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await hosts.claim(team, 'owner-a', 'Laptop', id, connectorKey);
    await expect(hosts.claim(team, 'owner-a', 'Copy', randomUUID(), connectorKey)).rejects.toThrow(
      /remote_team_host_key_digest_key/,
    );
    expect(await hosts.authenticate(id, connectorKey)).toEqual({ id, teamId: team, name: 'Laptop' });
    expect(await hosts.authenticate(id, key())).toBeUndefined();
    expect(await hosts.authenticate(randomUUID(), connectorKey)).toBeUndefined();
    expect(await hostRows.hostAccess(id, 'viewer-c')).toEqual({ id, teamId: team, name: 'Laptop', role: 'viewer' });
    expect(await hostRows.hostAccess(id, 'stranger')).toBeUndefined();
    await expect(hosts.revoke(team, 'operator-b', id)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(hosts.revoke(randomUUID(), 'owner-a', id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await hosts.revoke(team, 'owner-a', randomUUID())).toBe(false);
    expect(await hosts.revoke(team, 'owner-a', id)).toBe(true);
    expect(await hosts.revoke(team, 'owner-a', id)).toBe(false);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'host.enrolled', target: id },
      { actor: 'owner-a', action: 'host.revoked', target: id },
    ]);
  });

  it('issues a connector key with a new host and keeps only its digest', async () => {
    const enrolled = await hosts.enroll(team, 'owner-a', 'Server');
    expect(await hosts.authenticate(enrolled.id, enrolled.connectorKey)).toMatchObject({ name: 'Server' });
    expect(await fixture.seed`select key_digest as digest from remote_team_host where id=${enrolled.id}`).not.toEqual([
      { digest: enrolled.connectorKey },
    ]);
  });

  it('rechecks ownership under the team lock before enrolling or revoking', async () => {
    const added = await fixture.whileTeamLocked(
      team,
      () => hosts.claim(team, 'owner-a', 'Laptop', randomUUID(), key()),
      demote,
    );
    expect(added).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
    expect(await hostRows.hosts(team)).toEqual([]);
    await fixture.seed`update remote_team_member set role='owner' where team_id=${team} and subject='owner-a'`;
    const host = await fixture.host(team);
    const removed = await fixture.whileTeamLocked(team, () => hosts.revoke(team, 'owner-a', host.id), demote);
    expect(removed).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
    expect(await hostRows.hosts(team)).toHaveLength(1);
  });

  it('lists hosts by name with the policy revision they confirmed', async () => {
    const zeta = await fixture.host(team, 'zeta');
    const alpha = await fixture.host(team, 'Alpha');
    const other = await fixture.team('Other', { 'operator-b': 'owner' });
    const foreign = await fixture.host(other, 'Beta');
    const confirmedAt = new Date('2031-01-02T03:04:05.000Z');
    await fixture.seed`update remote_team_host set applied_policy_revision=1, policy_confirmed_at=${confirmedAt}
      where id=${alpha.id}`;
    const expected = [
      { id: alpha.id, teamId: team, name: 'Alpha', revision: 1, appliedRevision: 1, confirmedAt },
      { id: zeta.id, teamId: team, name: 'zeta', revision: 1, appliedRevision: null, confirmedAt: null },
    ];
    expect(await hostRows.hosts(team)).toEqual(expected);
    expect(await hostRows.visibleHosts('owner-a')).toEqual(expected);
    expect((await hostRows.visibleHosts('operator-b')).map(({ name }) => name)).toEqual(['Alpha', 'Beta', 'zeta']);
    expect((await hostRows.visibleHosts('operator-b'))[1]).toMatchObject({ id: foreign.id, teamId: other });
    expect(await hostRows.visibleHosts('stranger')).toEqual([]);
    expect(await hostRows.hosts(randomUUID())).toEqual([]);
  });

  it('answers nothing about hosts while no team database is configured', async () => {
    const disabled = new TeamHostRepository(new CloudDatabase(new CloudConfig({})));
    expect(await disabled.hostWithKey(randomUUID(), 'digest')).toBeUndefined();
    expect(await disabled.policyForHost(randomUUID(), 'digest')).toBeUndefined();
    expect(await disabled.confirmHostPolicy(randomUUID(), 'digest', 1, true, true)).toBe(false);
  });

  it('serves the versioned policy to an enrolled host and accepts its receipt', async () => {
    const host = await fixture.host(team);
    await policies.changeSkills(team, 'owner-a', { names: ['review'] });
    await policies.setHostPolicy(team, 'owner-a', { roomsDisabled: true, attendantDisabled: false });
    expect(await hostRows.policyForHost(host.id, host.digest)).toEqual({
      policy: { roomsDisabled: true, attendantDisabled: false },
      revision: 3,
      requiredSkills: ['review'],
      skillInstalls: [],
    });
    expect(await hostRows.policyForHost(host.id, 'wrong')).toBeUndefined();
    expect(await hostRows.confirmHostPolicy(host.id, 'wrong', 3, true, true)).toBe(false);
    expect(await hostRows.confirmHostPolicy(host.id, host.digest, 2, true, true)).toBe(false);
    expect(await hostRows.confirmHostPolicy(host.id, host.digest, 3, true, false)).toBe(false);
    expect(await hostRows.confirmHostPolicy(host.id, host.digest, 3, false, true)).toBe(true);
    expect(await hostRows.confirmHostPolicy(host.id, host.digest, 3, false, true)).toBe(true);
    await policies.changeSkills(team, 'owner-a', { install: install('lint') });
    expect(await hostRows.confirmHostPolicy(host.id, host.digest, 4, false, true)).toBe(false);
    expect(await hostRows.confirmHostPolicy(host.id, host.digest, 4, true, true)).toBe(true);
    const [stored] = await hostRows.hosts(team);
    expect(stored).toMatchObject({ revision: 4, appliedRevision: 4 });
    expect(Date.now() - (stored.confirmedAt?.getTime() ?? 0)).toBeLessThan(5000);
    await fixture.seed`update remote_team set host_policy_revision=3 where id=${team}`;
    expect(await hostRows.confirmHostPolicy(host.id, host.digest, 3, true, true)).toBe(false);
  });
});
