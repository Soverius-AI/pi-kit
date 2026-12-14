import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import { SessionArchiveRepository } from '../archive/session-archive.repository';
import { SessionArchiveService } from '../archive/session-archive.service';
import { GitCredentialRepository } from '../credentials/git-credential.repository';
import { GitCredentialsService } from '../credentials/git-credentials.service';
import type { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import type { TeamPolicyRepository } from './team-policy.repository';
import type { TeamPolicyService } from './team-policy.service';
import { TeamsFixture } from './teams.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Team policy repository', () => {
  const keys = { first: randomBytes(32).toString('base64url'), second: randomBytes(32).toString('base64url') };
  let fixture: SchemaTestDatabase;
  let relay: CloudDatabase;
  let settings: TeamPolicyRepository;
  let policies: TeamPolicyService;
  let team: string;

  const install = (name: string) => ({ name, source: `soverius/${name}` }) as RemoteSkillInstall;
  const vault = (active: string, held: Record<string, string>) =>
    new CloudConfig({
      PI_KIT_REMOTE_TEAM_KEYRING: JSON.stringify({ active, keys: held }),
      PI_KIT_REMOTE_WORKSPACE_GITHUB_ORIGIN: 'https://git.example.test',
    });
  const services = (config: CloudConfig) => {
    const kit = new TeamsFixture(relay, config);
    const credentials = new GitCredentialsService(
      new GitCredentialRepository(relay),
      kit.access,
      kit.audit,
      kit.vault,
      kit.policies,
      relay,
      config,
    );
    const archive = new SessionArchiveService(
      new SessionArchiveRepository(relay),
      kit.hosts,
      kit.policies,
      kit.access,
      kit.vault,
      relay,
      kit.audit,
    );
    credentials.onModuleInit();
    archive.onModuleInit();
    return { kit, credentials, archive };
  };
  const sealedWith = (id: string) =>
    fixture.seed<{ sealed: number }[]>`
      select (select count(*)::int from remote_team_key where encrypted like ${`v1.${id}.%`})
        + (select count(*)::int from remote_workspace_git_credential where encrypted like ${`v1.${id}.%`})
        + (select count(*)::int from remote_session_archive where sealed like ${`v1.${id}.%`}) as sealed`;
  const audit = (id = team) =>
    fixture.seed`select actor, action, target from remote_team_audit where team_id=${id} order by id`;
  const revision = async () =>
    (
      await fixture.seed<
        { revision: number }[]
      >`select host_policy_revision as revision from remote_team where id=${team}`
    )[0].revision;
  const demote: Parameters<SchemaTestDatabase['whileTeamLocked']>[2] = (sql) =>
    sql`update remote_team_member set role='operator' where team_id=${team} and subject='owner-a'`;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    relay = await fixture.relay();
    ({ policyRepository: settings, policies } = new TeamsFixture(relay, vault('first', { first: keys.first })));
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team, remote_cloud_account, remote_team_deletion cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator', 'viewer-c': 'viewer' });
  });

  it('saves the required skills and bumps the revision only on a change', async () => {
    expect(await settings.skillPolicy(team)).toEqual({ requiredSkills: [], skillInstalls: [] });
    expect(await policies.changeSkills(team, 'owner-a', { names: ['review', 'deploy'] })).toBe('saved');
    expect(await policies.changeSkills(team, 'owner-a', { names: ['review', 'deploy'] })).toBe('saved');
    expect(await revision()).toBe(2);
    expect(await policies.changeSkills(team, 'owner-a', { install: install('lint') })).toBe('saved');
    expect(await policies.changeSkills(team, 'owner-a', { install: install('lint') })).toBe('saved');
    expect(await settings.skillPolicy(team)).toEqual({
      requiredSkills: ['review', 'deploy', 'lint'],
      skillInstalls: [install('lint')],
    });
    expect(await policies.changeSkills(team, 'owner-a', { remove: 'unknown' })).toBe('saved');
    expect(await policies.changeSkills(team, 'owner-a', { names: ['review'] })).toBe('saved');
    expect(await settings.skillPolicy(team)).toEqual({
      requiredSkills: ['review', 'lint'],
      skillInstalls: [install('lint')],
    });
    expect(await policies.changeSkills(team, 'owner-a', { remove: 'lint' })).toBe('saved');
    expect(await settings.skillPolicy(team)).toEqual({ requiredSkills: ['review'], skillInstalls: [] });
    expect(await revision()).toBe(5);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'skills.updated', target: team },
      { actor: 'owner-a', action: 'skills.installation.saved', target: 'lint' },
      { actor: 'owner-a', action: 'skills.updated', target: team },
      { actor: 'owner-a', action: 'skills.installation.removed', target: 'lint' },
    ]);
    expect(await settings.skillPolicy(randomUUID())).toEqual({ requiredSkills: [], skillInstalls: [] });
  });

  it('allows twelve required skills and refuses a thirteenth', async () => {
    const names = Array.from({ length: 12 }, (_, index) => `skill-${index}`);
    expect(await policies.changeSkills(team, 'owner-a', { names })).toBe('saved');
    expect(await policies.changeSkills(team, 'owner-a', { install: install('extra') })).toBe('limit');
    expect(await policies.changeSkills(team, 'owner-a', { names: [...names, 'extra'] })).toBe('limit');
    expect((await settings.skillPolicy(team)).requiredSkills).toEqual(names);
  });

  it('refuses skill changes by anyone who is not the owner at that moment', async () => {
    await expect(policies.changeSkills(team, 'operator-b', { names: ['x'] })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(policies.changeSkills(randomUUID(), 'owner-a', { names: ['x'] })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const raced = await fixture.whileTeamLocked(
      team,
      () => policies.changeSkills(team, 'owner-a', { names: ['x'] }),
      demote,
    );
    expect(raced).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
  });

  it('stores the host policy over the defaults and audits a real change', async () => {
    expect(await settings.hostPolicy(team)).toEqual({ roomsDisabled: false, attendantDisabled: false });
    await policies.setHostPolicy(team, 'owner-a', { roomsDisabled: false, attendantDisabled: false });
    expect(await revision()).toBe(1);
    await policies.setHostPolicy(team, 'owner-a', { roomsDisabled: true, attendantDisabled: false });
    await policies.setHostPolicy(team, 'owner-a', { roomsDisabled: true, attendantDisabled: false });
    expect(await settings.hostPolicy(team)).toEqual({ roomsDisabled: true, attendantDisabled: false });
    await policies.setHostPolicy(team, 'owner-a', {
      roomsDisabled: true,
      attendantDisabled: false,
      directAccessLocked: true,
    });
    expect(await revision()).toBe(3);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'host-policy.updated', target: team },
      { actor: 'owner-a', action: 'host-policy.updated', target: team },
    ]);
    expect(await settings.hostPolicy(randomUUID())).toEqual({ roomsDisabled: false, attendantDisabled: false });
  });

  it('reports a workspace as ready only for a fresh receipt of the current revision', async () => {
    const host = await fixture.host(team);
    const confirm = (state: string) =>
      fixture.seed.unsafe(
        `update remote_team_host set applied_policy_revision=(select host_policy_revision from remote_team
          where id='${team}'), policy_confirmed_at=${state} where id='${host.id}'`,
      );
    await policies.setKey(team, 'owner-a', 'openai', 'key-o');
    await policies.setKey(team, 'owner-a', 'anthropic', 'key-a');
    await policies.changeSkills(team, 'owner-a', { install: install('lint') });
    const policy = await settings.runPolicy(team);
    expect(policy).toMatchObject({ requiredSkills: ['lint'], skillInstalls: [install('lint')], workspaceReady: false });
    expect(policy.keys.map(({ provider }) => provider).sort()).toEqual(['anthropic', 'openai']);
    expect(JSON.stringify(policy.keys)).not.toContain('key-o');
    expect((await settings.runPolicy(team, undefined, host.id)).workspaceReady).toBe(false);
    await confirm('now()');
    expect((await settings.runPolicy(team, undefined, host.id)).workspaceReady).toBe(true);
    expect((await settings.runPolicy(team, undefined, randomUUID())).workspaceReady).toBe(false);
    await confirm(`now() - interval '31 seconds'`);
    expect((await settings.runPolicy(team, undefined, host.id)).workspaceReady).toBe(false);
    await confirm(`now() - interval '29 seconds'`);
    expect((await settings.runPolicy(team, undefined, host.id)).workspaceReady).toBe(true);
    await policies.changeSkills(team, 'owner-a', { names: ['lint', 'more'] });
    expect((await settings.runPolicy(team, undefined, host.id)).workspaceReady).toBe(false);
    expect(await settings.runPolicy(randomUUID())).toEqual({
      requiredSkills: [],
      skillInstalls: [],
      keys: [],
      workspaceReady: false,
    });
  });

  it('hands a run the opened keys and refuses a workspace that has not confirmed the skill installations', async () => {
    const host = await fixture.host(team);
    await policies.setKey(team, 'owner-a', 'openai', 'key-o');
    expect(await policies.get(team, undefined, host.id)).toEqual({ requiredSkills: [], keys: { openai: 'key-o' } });
    await policies.changeSkills(team, 'owner-a', { install: install('lint') });
    expect(await policies.get(team)).toEqual({
      requiredSkills: ['lint'],
      skillInstalls: [install('lint')],
      keys: { openai: 'key-o' },
    });
    await expect(policies.get(team, undefined, host.id)).rejects.toThrow(
      'This workspace has not confirmed the current team skill installations.',
    );
    const { kit } = services(vault('second', { second: keys.second }));
    await expect(kit.policies.get(team)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('stores provider keys sealed and audits each real change', async () => {
    await policies.setKey(team, 'owner-a', 'openai', 'key-1');
    await policies.setKey(team, 'owner-a', 'anthropic', 'key-2');
    await policies.setKey(team, 'owner-a', 'openai', 'key-3');
    expect(await settings.keyProviders(team)).toEqual(['anthropic', 'openai']);
    expect((await policies.get(team)).keys).toEqual({ anthropic: 'key-2', openai: 'key-3' });
    await policies.dropKey(team, 'owner-a', 'openai');
    await policies.dropKey(team, 'owner-a', 'openai');
    expect(await settings.keyProviders(team)).toEqual(['anthropic']);
    expect(await settings.keyProviders(randomUUID())).toEqual([]);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'credential.saved', target: 'openai' },
      { actor: 'owner-a', action: 'credential.saved', target: 'anthropic' },
      { actor: 'owner-a', action: 'credential.saved', target: 'openai' },
      { actor: 'owner-a', action: 'credential.removed', target: 'openai' },
    ]);
  });

  it('rewraps keys, repository tokens and archived sessions in one audited step', async () => {
    const before = services(vault('first', { first: keys.first }));
    const after = services(vault('second', keys));
    const host = await fixture.host(team);
    const token = `github_pat_${'a'.repeat(30)}`;
    const snapshot = (index: number) => ({
      thread: `thread-${index}`,
      title: 't',
      updatedAt: index,
      messages: [],
      truncated: false,
    });
    await before.kit.policies.setKey(team, 'owner-a', 'openai', 'key-o');
    await after.kit.policies.setKey(team, 'owner-a', 'anthropic', 'key-a');
    await before.credentials.save(team, 'owner-a', { repository: 'soverius/alpha', token });
    await after.credentials.save(team, 'owner-a', { repository: 'soverius/beta', token });
    await before.archive.enable(team, 'owner-a', true);
    for (let index = 0; index < 70; index++)
      await (index % 2 ? before : after).archive.submit(host.id, host.digest, snapshot(index));
    await fixture.seed`delete from remote_team_audit`;
    expect(await sealedWith('first')).toEqual([{ sealed: 37 }]);
    await expect(after.kit.policies.rewrap(team, 'operator-b')).rejects.toBeInstanceOf(ForbiddenException);
    expect(await after.kit.policies.rewrap(team, 'owner-a')).toEqual({ rewrapped: 37 });
    expect(await after.kit.policies.rewrap(team, 'owner-a')).toEqual({ rewrapped: 0 });
    expect(await audit()).toEqual([{ actor: 'owner-a', action: 'credential.rewrapped', target: '37' }]);
    expect(await sealedWith('first')).toEqual([{ sealed: 0 }]);
    expect(await sealedWith('second')).toEqual([{ sealed: 74 }]);
    const rotated = services(vault('second', { second: keys.second }));
    expect((await rotated.kit.policies.get(team)).keys).toEqual({ anthropic: 'key-a', openai: 'key-o' });
    expect(await rotated.credentials.checkoutToken(team, 'owner-a', 'soverius/alpha', 'https://git.example.test')).toBe(
      token,
    );
    expect(await rotated.archive.read(team, 'viewer-c', host.id, 'thread-1')).toEqual(snapshot(1));
  });

  it('rewraps nothing when one sealed value cannot be opened', async () => {
    const before = services(vault('first', { first: keys.first }));
    const host = await fixture.host(team);
    await before.kit.policies.setKey(team, 'owner-a', 'openai', 'key-o');
    await before.archive.enable(team, 'owner-a', true);
    await before.archive.submit(host.id, host.digest, {
      thread: 'thread-1',
      title: 't',
      updatedAt: 1,
      messages: [],
      truncated: false,
    });
    await fixture.seed`update remote_session_archive set sealed = replace(sealed, 'v1.first.', 'v1.lost.')`;
    await fixture.seed`delete from remote_team_audit`;
    const after = services(vault('second', keys));
    await expect(after.kit.policies.rewrap(team, 'owner-a')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(await sealedWith('second')).toEqual([{ sealed: 0 }]);
    expect(await sealedWith('first')).toEqual([{ sealed: 1 }]);
    expect(await audit()).toEqual([]);
  });

  describe('owner writes after a concurrent demotion', () => {
    it('refuses to change the host policy', async () => {
      const policy = { roomsDisabled: true, attendantDisabled: true };
      await expect(policies.setHostPolicy(team, 'operator-b', policy)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(policies.setHostPolicy(randomUUID(), 'owner-a', policy)).rejects.toBeInstanceOf(NotFoundException);
      const raced = await fixture.whileTeamLocked(team, () => policies.setHostPolicy(team, 'owner-a', policy), demote);
      expect(raced).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
      expect(await settings.hostPolicy(team)).toEqual({ roomsDisabled: false, attendantDisabled: false });
      expect(await audit()).toEqual([]);
    });

    it('refuses to save or remove a provider key', async () => {
      await policies.setKey(team, 'owner-a', 'openai', 'key-1');
      await expect(policies.setKey(team, 'operator-b', 'openai', 'x')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(policies.dropKey(team, 'operator-b', 'openai')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(policies.setKey(randomUUID(), 'owner-a', 'openai', 'x')).rejects.toBeInstanceOf(NotFoundException);
      const saved = await fixture.whileTeamLocked(team, () => policies.setKey(team, 'owner-a', 'openai', 'x'), demote);
      expect(saved).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
      await fixture.seed`update remote_team_member set role='owner' where team_id=${team} and subject='owner-a'`;
      const removed = await fixture.whileTeamLocked(team, () => policies.dropKey(team, 'owner-a', 'openai'), demote);
      expect(removed).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
      expect((await policies.get(team)).keys).toEqual({ openai: 'key-1' });
      expect(await audit()).toHaveLength(1);
    });
  });
});
