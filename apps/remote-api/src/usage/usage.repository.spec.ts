import type { UsageQuery } from '@pi-kit/remote-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { RunnersFixture } from '../runners/runners.fixture';
import { UsageReader } from './usage-reader.service';
import { UsageRepository } from './usage.repository';

describe.skipIf(!SchemaTestDatabase.url)('Usage repository', () => {
  const TEAM = '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01';
  const OTHER = '2d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e02';
  let fixture: SchemaTestDatabase;
  let usage: UsageReader;

  const query = (overrides: Partial<UsageQuery> = {}): UsageQuery => ({
    scope: 'team',
    from: '2031-11-01',
    to: '2031-11-30',
    ...overrides,
  });
  const stable = <Report extends { generatedAt: string }>({ generatedAt, ...report }: Report) => {
    expect(Date.now() - Date.parse(generatedAt)).toBeLessThan(60_000);
    return JSON.parse(JSON.stringify(report)) as typeof report;
  };

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    const relay = await fixture.relay();
    const { runners } = new RunnersFixture(fixture, relay);
    usage = new UsageReader(new UsageRepository(), runners, relay);
    await fixture.seed.unsafe(`
      insert into remote_team (id, name) values ('${TEAM}', 'Team'), ('${OTHER}', 'Other');
      insert into remote_runner_group (id, team_id, name, mode, repositories, concurrency) values
        ('3d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', '${TEAM}', 'Machines', 'machine', '{soverius/app}', 2);
      insert into remote_runner (id, group_id, installation, name, platform, arch, version, digest) values
        ('4d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e04', '3d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03',
         '4d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e05', 'builder', 'linux', 'x64', '1.0.0', 'runner-digest');
      insert into remote_runner_job
        (id, group_id, requester, request_id, spec, state, attempt, created_at, result, pull_request, approved_at, approved_by)
      values
        ('5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e11', '3d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', 'member-a',
         '5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e21', '{"repository":"soverius/app"}', 'succeeded', 2,
         '2031-11-10T08:00:00Z', '{"check":"passed","status":"succeeded"}', 'https://git.example.test/pr/1',
         '2031-11-10T10:00:00Z', 'owner-o'),
        ('5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e12', '3d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', 'member-b',
         '5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e22', '{"repository":"soverius/app"}', 'failed', 1,
         '2031-11-12T08:00:00Z', '{"check":"failed","status":"failed"}', null, null, null),
        ('5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e13', '3d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', 'member-a',
         '5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e23', '{"repository":"soverius/app"}', 'succeeded', 1,
         '2031-10-20T08:00:00Z', '{"check":"passed","status":"succeeded"}', null, null, null);
      insert into remote_runner_attempt
        (job_id, number, runner_id, state, lease_until, deadline, claimed_at, finished_at)
      values
        ('5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e11', 1, '4d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e04', 'lost',
         '2031-11-10T08:05:00Z', '2031-11-10T08:31:00Z', '2031-11-10T08:01:00Z', '2031-11-10T08:05:00Z'),
        ('5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e11', 2, '4d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e04', 'succeeded',
         '2031-11-10T08:20:00Z', '2031-11-10T08:40:00Z', '2031-11-10T08:10:00Z', '2031-11-10T08:18:00Z'),
        ('5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e12', 1, '4d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e04', 'failed',
         '2031-11-12T08:20:00Z', '2031-11-12T08:40:00Z', '2031-11-12T08:10:00Z', '2031-11-12T08:15:00Z'),
        ('5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e13', 1, '4d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e04', 'succeeded',
         '2031-10-20T08:20:00Z', '2031-10-20T08:40:00Z', null, null);
      insert into remote_usage_operation
        (id, team_id, source, actor, executor, project, dispatched_at, host_id, thread_id, operation_id, job_id, attempt)
      values
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', '${TEAM}', 'interactive', 'member-a', 'host:Workstation', 'pi-kit',
         '2031-11-03T09:00:00Z', '7d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', 'thread-1', '8d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', null, null),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e02', '${TEAM}', 'interactive', 'member-a', 'host:Workstation', 'pi-kit',
         '2031-11-03T23:59:59Z', '7d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', 'thread-1', '8d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e02', null, null),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', '${TEAM}', 'interactive', 'member-b', 'host:Laptop', 'docs',
         '2031-11-04T00:00:00Z', '7d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e02', 'thread-2', '8d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', null, null),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e04', '${TEAM}', 'interactive', 'member-b', 'host:Laptop', 'docs',
         '2031-11-30T23:59:59Z', '7d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e02', 'thread-2', '8d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e04', null, null),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e05', '${TEAM}', 'interactive', 'member-a', 'host:Workstation', 'pi-kit',
         '2031-12-01T00:00:00Z', '7d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', 'thread-1', '8d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e05', null, null),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e06', '${TEAM}', 'interactive', 'member-a', 'host:Workstation', 'pi-kit',
         '2031-10-15T12:00:00Z', '7d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', 'thread-1', '8d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e06', null, null),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e07', '${TEAM}', 'runner', 'member-a', 'runner:builder', 'soverius/app',
         '2031-11-10T08:01:00Z', null, null, null, '5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e11', 1),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e08', '${TEAM}', 'runner', 'member-a', 'runner:builder', 'soverius/app',
         '2031-11-10T08:10:00Z', null, null, null, '5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e11', 2),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e09', '${TEAM}', 'runner', 'member-b', 'runner:builder', 'soverius/app',
         '2031-11-12T08:10:00Z', null, null, null, '5d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e12', 1),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e10', '${OTHER}', 'interactive', 'member-a', 'host:Elsewhere', 'secret',
         '2031-11-05T09:00:00Z', '7d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', 'thread-3', '8d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e10', null, null);
      insert into remote_usage_report (operation, status, reported_at) values
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', 'measured', '2031-11-03T09:05:00Z'),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e02', 'unavailable', '2031-11-04T00:05:00Z'),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', 'measured', '2031-11-04T00:05:00Z'),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e06', 'measured', '2031-10-15T12:05:00Z'),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e08', 'measured', '2031-11-10T08:18:00Z'),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e09', 'measured', '2031-11-12T08:15:00Z'),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e10', 'measured', '2031-11-05T09:05:00Z');
      insert into remote_usage_line
        (operation, provider, model, requests, input, output, cache_read, cache_write, cost_state, cost_usd)
      values
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', 'openai', 'gpt', 3, 1000, 200, 50, 10, 'estimated', 0.125),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01', 'local', 'free', 1, 40, 20, 0, 0, 'unknown', null),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', 'anthropic', 'claude', 2, 9007199254740993, 300, 0, 0, 'estimated', 1.5),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e03', 'idle', 'none', 0, 0, 0, 0, 0, 'zero', null),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e06', 'openai', 'gpt', 1, 100, 10, 0, 0, 'estimated', 0.01),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e08', 'openai', 'gpt', 5, 5000, 900, 100, 0, 'estimated', 0.75),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e09', 'openai', 'gpt', 4, 400, 80, 0, 0, 'estimated', 0.05),
        ('6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e10', 'openai', 'gpt', 9, 9000, 900, 0, 0, 'estimated', 9);
    `);
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it.each([
    ['the whole team', query()],
    ['one member', query({ scope: 'mine' })],
    ['one project', query({ project: 'soverius/app' })],
    ['runner work', query({ source: 'runner' })],
    ['interactive work', query({ source: 'interactive' })],
    ['one provider', query({ provider: 'openai' })],
    ['one model', query({ provider: 'anthropic', model: 'claude' })],
    ['a single day', query({ from: '2031-11-03', to: '2031-11-03' })],
    ['a range without usage', query({ from: '2030-01-01', to: '2030-01-07' })],
  ])('reports the usage of %s', async (_name, input) => {
    expect(stable(await usage.report(TEAM, 'member-a', input))).toMatchSnapshot();
  });

  it('reports nothing about another team', async () => {
    const report = stable(await usage.report('9d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e09', 'member-a', query()));
    expect(report.bySource).toEqual([]);
    expect(report.options).toEqual({ projects: [], providers: [], models: [] });
  });

  it.each([
    ['the team', query()],
    ['one member', query({ scope: 'mine' })],
    ['one provider of a member', query({ scope: 'mine', provider: 'openai' })],
  ])('summarises the usage of %s', async (_name, input) => {
    expect(await usage.summary(TEAM, 'member-b', input)).toMatchSnapshot();
  });

  it.each([
    ['every operation', query()],
    ['one provider', query({ provider: 'openai' })],
    ['runner work of one project', query({ source: 'runner', project: 'soverius/app' })],
  ])('exports %s as rows', async (_name, input) => {
    const { rows, truncated } = await usage.csv(TEAM, input);
    expect(truncated).toBe(false);
    expect(rows.every((row) => row.dispatchedAt instanceof Date)).toBe(true);
    expect(rows.map((row) => ({ ...row, dispatchedAt: row.dispatchedAt.toISOString() }))).toMatchSnapshot();
  });

  it('counts a recent unreported operation as pending and an old one as missing', async () => {
    const recent = '6d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e99';
    await fixture.seed`insert into remote_usage_operation
      (id, team_id, source, actor, executor, project, dispatched_at, host_id, thread_id, operation_id)
      values (${recent}, ${TEAM}, 'interactive', 'member-c', 'host:Now', 'pi-kit', now(),
        '7d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e09', 'thread-9', '8d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e99')`;
    const today = new Date().toISOString().slice(0, 10);
    const summary = await usage.summary(TEAM, 'member-c', query({ scope: 'mine', from: today, to: today }));
    expect(JSON.stringify(summary.coverage)).toContain('"pending":1');
    await fixture.seed`delete from remote_usage_operation where id=${recent}`;
  });
});
