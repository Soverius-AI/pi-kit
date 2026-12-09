import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import type { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { TeamsFixture } from '../teams/teams.fixture';
import { GitCredentialRepository } from './git-credential.repository';
import { GitCredentialsService } from './git-credentials.service';

describe.skipIf(!SchemaTestDatabase.url)('Workspace credential repository', () => {
  const ORIGIN = 'https://git.example.test';
  const OTHER_ORIGIN = 'https://other.example.test';
  const vaultKey = randomBytes(32).toString('base64url');
  let fixture: SchemaTestDatabase;
  let relay: CloudDatabase;
  let credentials: GitCredentialsService;
  let team: string;

  const token = (repository: string) => `github_pat_${repository.replace(/\W/g, '_')}_${'a'.repeat(20)}`;
  const service = (origin: string) => {
    const config = new CloudConfig({
      PI_KIT_REMOTE_TEAM_ENCRYPTION_KEY: vaultKey,
      PI_KIT_REMOTE_WORKSPACE_GITHUB_ORIGIN: origin,
    });
    const kit = new TeamsFixture(relay, config);
    return new GitCredentialsService(
      new GitCredentialRepository(relay),
      kit.access,
      kit.audit,
      kit.vault,
      kit.policies,
      relay,
      config,
    );
  };
  const save = (repository: string, actor = 'owner-a', target = team) =>
    credentials.save(target, actor, { repository, token: token(repository) });
  const stored = () =>
    fixture.seed<{ team: string; repository: string; origin: string; encrypted: string }[]>`
      select team_id as team, repository, origin, encrypted from remote_workspace_git_credential
      order by team_id, repository`;
  const audit = () =>
    fixture.seed`select actor, action, target from remote_team_audit where team_id=${team} order by id`;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    relay = await fixture.relay();
    credentials = service(ORIGIN);
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator' });
  });

  it('saves a sealed credential for the owner and records it in the audit', async () => {
    await save('soverius/zeta');
    await save('soverius/alpha');
    const rows = await stored();
    expect(rows.map(({ encrypted: _sealed, ...row }) => row)).toEqual([
      { team, repository: 'soverius/alpha', origin: ORIGIN },
      { team, repository: 'soverius/zeta', origin: ORIGIN },
    ]);
    for (const { repository, encrypted } of rows) expect(encrypted).not.toContain(token(repository));
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'workspace.git-token.saved', target: 'soverius/zeta' },
      { actor: 'owner-a', action: 'workspace.git-token.saved', target: 'soverius/alpha' },
    ]);
  });

  it('replaces the origin and the token of a repository that is saved again', async () => {
    await save('soverius/alpha');
    const moved = service(OTHER_ORIGIN);
    const replacement = `github_pat_${'b'.repeat(30)}`;
    await moved.save(team, 'owner-a', { repository: 'soverius/alpha', token: replacement });
    expect(await stored()).toMatchObject([{ team, repository: 'soverius/alpha', origin: OTHER_ORIGIN }]);
    expect(await moved.checkoutToken(team, 'owner-a', 'soverius/alpha', OTHER_ORIGIN)).toBe(replacement);
    await expect(credentials.checkoutToken(team, 'owner-a', 'soverius/alpha', ORIGIN)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(await audit()).toHaveLength(2);
  });

  it('lists the repositories of one team by name without their tokens, for the owner only', async () => {
    const other = await fixture.team('Other', { 'owner-a': 'owner' });
    await save('soverius/zeta');
    await save('soverius/alpha');
    await save('soverius/beta', 'owner-a', other);
    expect(await credentials.list(team, 'owner-a')).toEqual([
      { repository: 'soverius/alpha', origin: ORIGIN },
      { repository: 'soverius/zeta', origin: ORIGIN },
    ]);
    await expect(credentials.list(team, 'operator-b')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(credentials.list(team, 'stranger')).rejects.toBeInstanceOf(NotFoundException);
    await expect(credentials.list(randomUUID(), 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('hands the token only to the owner and only for the exact binding', async () => {
    await save('soverius/alpha');
    const missing = new ConflictException('Save a checkout token for this exact repository in Team settings.');
    expect(await credentials.checkoutToken(team, 'owner-a', 'soverius/alpha', ORIGIN)).toBe(token('soverius/alpha'));
    await expect(credentials.checkoutToken(team, 'operator-b', 'soverius/alpha', ORIGIN)).rejects.toThrow(missing);
    await expect(credentials.checkoutToken(team, 'stranger', 'soverius/alpha', ORIGIN)).rejects.toThrow(missing);
    await expect(credentials.checkoutToken(team, 'owner-a', 'soverius/beta', ORIGIN)).rejects.toThrow(missing);
    await expect(credentials.checkoutToken(randomUUID(), 'owner-a', 'soverius/alpha', ORIGIN)).rejects.toThrow(missing);
    await expect(credentials.checkoutToken(team, 'owner-a', 'soverius/alpha', OTHER_ORIGIN)).rejects.toThrow(
      new ConflictException('This workspace uses a different GitHub origin.'),
    );
  });

  it('removes a credential once and audits only a real removal', async () => {
    await save('soverius/alpha');
    await credentials.discard(team, 'owner-a', 'soverius/alpha');
    await credentials.discard(team, 'owner-a', 'soverius/alpha');
    expect(await stored()).toEqual([]);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'workspace.git-token.saved', target: 'soverius/alpha' },
      { actor: 'owner-a', action: 'workspace.git-token.removed', target: 'soverius/alpha' },
    ]);
  });

  it('refuses everyone but the owner and writes nothing', async () => {
    await save('soverius/alpha');
    await expect(save('soverius/beta', 'operator-b')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(credentials.discard(team, 'operator-b', 'soverius/alpha')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(save('soverius/beta', 'stranger')).rejects.toBeInstanceOf(NotFoundException);
    await expect(credentials.discard(team, 'stranger', 'soverius/alpha')).rejects.toBeInstanceOf(NotFoundException);
    await expect(save('soverius/beta', 'owner-a', randomUUID())).rejects.toBeInstanceOf(NotFoundException);
    await expect(credentials.discard(randomUUID(), 'owner-a', 'soverius/alpha')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(await stored()).toMatchObject([{ team, repository: 'soverius/alpha' }]);
    expect(await audit()).toHaveLength(1);
  });

  it('rechecks ownership under the team lock', async () => {
    const demote: Parameters<typeof fixture.whileTeamLocked>[2] = (sql) =>
      sql`update remote_team_member set role='operator' where team_id=${team} and subject='owner-a'`;
    const saved = await fixture.whileTeamLocked(team, () => save('soverius/alpha'), demote);
    expect(saved).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
    await fixture.seed`update remote_team_member set role='owner' where team_id=${team} and subject='owner-a'`;
    await save('soverius/alpha');
    const removed = await fixture.whileTeamLocked(
      team,
      () => credentials.discard(team, 'owner-a', 'soverius/alpha'),
      demote,
    );
    expect(removed).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
    expect(await stored()).toHaveLength(1);
  });
});
