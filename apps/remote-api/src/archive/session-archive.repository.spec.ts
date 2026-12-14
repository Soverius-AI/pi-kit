import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { TeamsFixture } from '../teams/teams.fixture';
import { SessionArchiveRepository } from './session-archive.repository';
import { SessionArchiveService } from './session-archive.service';

describe.skipIf(!SchemaTestDatabase.url)('Session archive repository', () => {
  let fixture: SchemaTestDatabase;
  let archive: SessionArchiveService;
  let team: string;
  let host: { id: string; digest: string };

  const snapshot = (thread: string, updatedAt: number, title = `Title ${thread}`) => ({
    thread,
    title,
    updatedAt,
    messages: [{ id: `${thread}-1`, role: 'user' as const, text: `Hello from ${thread}` }],
    truncated: false,
  });
  const submit = (source: { id: string; digest: string }, sent: ReturnType<typeof snapshot>) =>
    archive.submit(source.id, source.digest, sent);
  const audit = () =>
    fixture.seed`select actor, action, target from remote_team_audit where team_id=${team} order by id`;
  const stored = () =>
    fixture.seed<{ hostName: string; thread: string; title: string; updatedAt: number; sealed: string }[]>`
      select host_name as "hostName", thread_id as thread, title, updated_ms::float8 as "updatedAt", sealed
      from remote_session_archive order by thread_id`;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    const relay = await fixture.relay();
    const kit = new TeamsFixture(
      relay,
      new CloudConfig({ PI_KIT_REMOTE_TEAM_ENCRYPTION_KEY: randomBytes(32).toString('base64url') }),
    );
    archive = new SessionArchiveService(
      new SessionArchiveRepository(relay),
      kit.hosts,
      kit.policies,
      kit.access,
      kit.vault,
      relay,
      kit.audit,
    );
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'viewer-c': 'viewer' });
    host = await fixture.host(team, 'Workstation');
  });

  it('reads the archive policy of an enrolled host', async () => {
    expect(await archive.policyForHost(host.id, host.digest)).toEqual({ team, enabled: false });
    await archive.enable(team, 'owner-a', true);
    expect(await archive.policyForHost(host.id, host.digest)).toEqual({ team, enabled: true });
    await expect(archive.policyForHost(host.id, 'wrong')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(archive.policyForHost(randomUUID(), host.digest)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('lets the owner switch archiving and audits only a change', async () => {
    await archive.enable(team, 'owner-a', false);
    await archive.enable(team, 'owner-a', true);
    await archive.enable(team, 'owner-a', true);
    await archive.enable(team, 'owner-a', false);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'sessions.archive.enabled', target: team },
      { actor: 'owner-a', action: 'sessions.archive.disabled', target: team },
    ]);
  });

  it('refuses a policy change by anyone but the owner', async () => {
    await expect(archive.enable(team, 'viewer-c', true)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(archive.enable(team, 'stranger', true)).rejects.toBeInstanceOf(NotFoundException);
    await expect(archive.enable(randomUUID(), 'owner-a', true)).rejects.toBeInstanceOf(NotFoundException);
    const demoted = await fixture.whileTeamLocked(
      team,
      () => archive.enable(team, 'owner-a', true),
      (sql) => sql`update remote_team_member set role='operator' where team_id=${team} and subject='owner-a'`,
    );
    expect(demoted).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
    expect(await audit()).toEqual([]);
  });

  it('saves a snapshot only while the team archives sessions and the host proves itself', async () => {
    await submit(host, snapshot('thread-1', 10));
    expect(await stored()).toEqual([]);
    await archive.enable(team, 'owner-a', true);
    await expect(submit({ id: host.id, digest: 'wrong' }, snapshot('thread-1', 10))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(submit({ id: randomUUID(), digest: host.digest }, snapshot('thread-1', 10))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(archive.submit(host.id, host.digest, { thread: 'thread-1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(await stored()).toEqual([]);
    await submit(host, snapshot('thread-1', 10));
    const [saved] = await stored();
    expect(saved).toMatchObject({
      hostName: 'Workstation',
      thread: 'thread-1',
      title: 'Title thread-1',
      updatedAt: 10,
    });
    expect(saved.sealed).not.toContain('Hello from thread-1');
    expect(await archive.read(team, 'viewer-c', host.id, 'thread-1')).toEqual(snapshot('thread-1', 10));
  });

  it('keeps the newest snapshot of a thread and follows a renamed host', async () => {
    await archive.enable(team, 'owner-a', true);
    await submit(host, snapshot('thread-1', 10));
    await submit(host, snapshot('thread-1', 9, 'Older'));
    expect((await stored())[0]).toMatchObject({ title: 'Title thread-1', updatedAt: 10 });
    await fixture.seed`update remote_team_host set name='Renamed' where id=${host.id}`;
    await submit(host, snapshot('thread-1', 10, 'Same'));
    expect((await stored())[0]).toMatchObject({ hostName: 'Renamed', title: 'Same', updatedAt: 10 });
    await submit(host, snapshot('thread-1', 1764000000123, 'New'));
    expect(await stored()).toMatchObject([
      { hostName: 'Renamed', thread: 'thread-1', title: 'New', updatedAt: 1764000000123 },
    ]);
    expect(await archive.read(team, 'owner-a', host.id, 'thread-1')).toMatchObject({ title: 'New' });
  });

  it('lets only an owner erase a saved copy and prevents the connector from restoring it', async () => {
    await archive.enable(team, 'owner-a', true);
    const other = await fixture.host(team, 'Laptop');
    const target = { host: host.id, thread: 'thread-1' };
    await submit(host, snapshot(target.thread, 10));
    await submit(other, snapshot(target.thread, 10));
    await expect(archive.erase(team, 'viewer-c', target)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(archive.erase(team, 'stranger', 'all')).rejects.toBeInstanceOf(NotFoundException);
    await archive.erase(team, 'owner-a', target);
    await submit(host, snapshot(target.thread, 20));
    await expect(archive.read(team, 'owner-a', host.id, target.thread)).rejects.toBeInstanceOf(NotFoundException);
    expect((await archive.list(team, 'viewer-c')).sessions).toMatchObject([{ host: other.id }]);
    expect(await stored()).toContainEqual({ thread: target.thread, title: '', hostName: '', updatedAt: 0, sealed: '' });
    expect((await audit()).at(-1)).toMatchObject({ action: 'sessions.archive.deleted', actor: 'owner-a', target: '1' });
  });

  it('lists the archive for members, newest first, at most 100 sessions', async () => {
    await archive.enable(team, 'owner-a', true);
    const second = await fixture.host(team, 'Laptop');
    const hosts = [host, second].sort((left, right) => left.id.localeCompare(right.id));
    await submit(hosts[1], snapshot('thread-b', 20));
    await submit(hosts[0], snapshot('thread-b', 20));
    await submit(hosts[0], snapshot('thread-a', 20));
    await submit(host, snapshot('thread-new', 30));
    const names = new Map([
      [host.id, 'Workstation'],
      [second.id, 'Laptop'],
    ]);
    const row = (id: string, thread: string, updatedAt: number) => ({
      host: id,
      hostName: names.get(id),
      thread,
      title: `Title ${thread}`,
      updatedAt,
    });
    expect(await archive.list(team, 'viewer-c')).toEqual({
      enabled: true,
      sessions: [
        row(host.id, 'thread-new', 30),
        row(hosts[0].id, 'thread-a', 20),
        row(hosts[0].id, 'thread-b', 20),
        row(hosts[1].id, 'thread-b', 20),
      ],
    });
    for (let index = 0; index < 100; index++) await submit(host, snapshot(`bulk-${index}`, 100 + index));
    const listed = await archive.list(team, 'owner-a');
    expect(listed.sessions).toHaveLength(100);
    expect(listed.sessions[0]).toMatchObject({ thread: 'bulk-99', updatedAt: 199 });
    await archive.enable(team, 'owner-a', false);
    expect((await archive.list(team, 'owner-a')).enabled).toBe(false);
    const other = await fixture.team('Other', { 'owner-a': 'owner' });
    await archive.enable(other, 'owner-a', true);
    await submit(await fixture.host(other, 'Other machine'), snapshot('other', 100));
    await expect(archive.erase(team, 'viewer-c', 'all')).rejects.toBeInstanceOf(ForbiddenException);
    await archive.erase(team, 'owner-a', 'all');
    expect(await archive.list(team, 'owner-a')).toEqual({ enabled: false, sessions: [] });
    expect((await archive.list(other, 'owner-a')).sessions).toHaveLength(1);
    expect((await audit()).at(-1)).toMatchObject({ action: 'sessions.archive.cleared', actor: 'owner-a' });
  });

  it('hides the archive from people outside the team', async () => {
    await archive.enable(team, 'owner-a', true);
    await submit(host, snapshot('thread-1', 10));
    expect(await archive.read(team, 'viewer-c', host.id, 'thread-1')).toMatchObject({ thread: 'thread-1' });
    await expect(archive.read(team, 'stranger', host.id, 'thread-1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(archive.read(team, 'owner-a', host.id, 'thread-2')).rejects.toBeInstanceOf(NotFoundException);
    await expect(archive.read(team, 'owner-a', randomUUID(), 'thread-1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(archive.list(team, 'stranger')).rejects.toBeInstanceOf(NotFoundException);
    await expect(archive.list(randomUUID(), 'owner-a')).rejects.toBeInstanceOf(NotFoundException);
  });
});
