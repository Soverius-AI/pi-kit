import { ForbiddenException } from '@nestjs/common';
import { RemoteHostPolicySchema, RemoteVersionedHostPolicySchema } from '@pi-kit/remote-protocol';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Digest } from '../app/digest';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { HostPolicyService, type HostPolicyRequest } from '../hosts/host-policy.service';
import { TeamsFixture } from './teams.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Team switch for local models', () => {
  const key = 'k'.repeat(43);
  const authorization = `Bearer ${key}`;
  const locks = { roomsDisabled: false, attendantDisabled: false };
  const off = { ...locks, localModelsDisabled: true };
  const request: HostPolicyRequest = {
    version: '2',
    skillInstalls: undefined,
    localSkills: undefined,
    directAccess: undefined,
    localModels: undefined,
  };
  let fixture: SchemaTestDatabase;
  let kit: TeamsFixture;
  let delivery: HostPolicyService;
  let team: string;
  let host: string;

  const revision = async () =>
    (
      await fixture.seed<
        { revision: number }[]
      >`select host_policy_revision as revision from remote_team where id=${team}`
    )[0].revision;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    kit = new TeamsFixture(await fixture.relay());
    delivery = new HostPolicyService(kit.hosts);
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team, remote_cloud_account, remote_team_deletion cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator' });
    ({ id: host } = await fixture.host(team));
    await fixture.seed`update remote_team_host set key_digest=${Digest.sha256(key)} where id=${host}`;
  });

  it('stores the switch with the host policy, bumps the revision and audits the change', async () => {
    expect(await kit.policyRepository.hostPolicy(team)).toEqual(locks);
    await kit.policies.setHostPolicy(team, 'owner-a', off);
    await kit.policies.setHostPolicy(team, 'owner-a', off);
    expect(await kit.policyRepository.hostPolicy(team)).toEqual(off);
    expect(await revision()).toBe(2);
    await kit.policies.setHostPolicy(team, 'owner-a', locks);
    expect(await kit.policyRepository.hostPolicy(team)).toEqual(locks);
    expect(await revision()).toBe(3);
    expect(await fixture.seed`select actor, action from remote_team_audit where team_id=${team} order by id`).toEqual([
      { actor: 'owner-a', action: 'host-policy.updated' },
      { actor: 'owner-a', action: 'host-policy.updated' },
    ]);
  });

  it('lets only the owner turn local models off', async () => {
    await expect(kit.policies.setHostPolicy(team, 'operator-b', off)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await kit.policyRepository.hostPolicy(team)).toEqual(locks);
  });

  it('delivers the stored switch to a computer that asks for it and a policy older computers can parse otherwise', async () => {
    await kit.policies.setHostPolicy(team, 'owner-a', { ...off, directAccessLocked: true });
    const current = await delivery.deliver(host, authorization, { ...request, localModels: '1' });
    expect(current).toEqual({ policy: off, revision: 2 });
    expect(RemoteVersionedHostPolicySchema.parse(current).policy.localModelsDisabled).toBe(true);
    const older = await delivery.deliver(host, authorization, request);
    expect(older).toEqual({ policy: locks, revision: 2 });
    const oldest = await delivery.deliver(host, authorization, { ...request, version: undefined });
    expect(oldest).toEqual(locks);
    expect(
      RemoteHostPolicySchema.omit({ directAccessLocked: true, localModelsDisabled: true }).strict().parse(oldest),
    ).toEqual(locks);
  });
});
