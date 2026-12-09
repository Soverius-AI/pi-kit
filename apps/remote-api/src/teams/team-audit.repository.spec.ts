import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import type { TeamAuditRepository } from './team-audit.repository';
import type { TeamAudit } from './team-audit.service';
import { TeamsFixture } from './teams.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Team audit repository', () => {
  let fixture: SchemaTestDatabase;
  let relay: CloudDatabase;
  let entries: TeamAuditRepository;
  let auditLog: TeamAudit;
  let team: string;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    relay = await fixture.relay();
    ({ auditRepository: entries, audit: auditLog } = new TeamsFixture(relay));
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner' });
  });

  it('pages the audit newest first, 51 rows at a time', async () => {
    for (let index = 0; index < 60; index++) await auditLog.record(team, 'owner-a', 'test.event', `target-${index}`);
    const first = await entries.recent(team);
    expect(first).toHaveLength(51);
    expect(first[0]).toMatchObject({ actor: 'owner-a', action: 'test.event', target: 'target-59' });
    expect(typeof first[0].id).toBe('string');
    expect(first[0].recordedAt).toBeInstanceOf(Date);
    expect(first.map(({ id }) => Number(id))).toEqual([...first.map(({ id }) => Number(id))].sort((a, b) => b - a));
    const rest = await entries.recent(team, first[49].id);
    expect(rest.map(({ target }) => target)).toEqual(Array.from({ length: 10 }, (_, index) => `target-${9 - index}`));
    expect(await entries.recent(randomUUID())).toEqual([]);
    expect(Object.keys(first[0]).sort()).toEqual(['action', 'actor', 'id', 'recordedAt', 'target']);
  });

  it('counts the recent entries of the named actions', async () => {
    await auditLog.record(team, 'owner-a', 'invite.created', 'a');
    await auditLog.record(team, 'owner-a', 'invite.resent', 'a');
    await auditLog.record(team, 'owner-a', 'member.saved', 'b');
    await fixture.seed`update remote_team_audit set recorded_at = now() - interval '2 minutes' where action='invite.resent'`;
    const sent = (seconds: number) =>
      relay.transaction((tx) => entries.recentCount(tx, team, ['invite.created', 'invite.resent'], seconds));
    expect(await sent(60)).toBe(1);
    expect(await sent(600)).toBe(2);
    expect(await relay.transaction((tx) => entries.recentCount(tx, randomUUID(), ['invite.created'], 600))).toBe(0);
  });
});
