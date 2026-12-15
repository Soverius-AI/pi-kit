import { CloudConfig } from '../app/cloud-config';
import { ConflictException } from '@nestjs/common';
import { INTERACTIVE_USAGE_WINDOW_MS, type UsageMeasurement } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { RunnersFixture } from '../runners/runners.fixture';
import { UsageReader } from './usage-reader.service';
import { UsageRepository } from './usage.repository';
import { UsageLedger, type InteractiveAttribution } from './usage-ledger';
import { UsageLedgerRepository } from './usage-ledger.repository';

describe.skipIf(!SchemaTestDatabase.url)('Usage ledger', () => {
  let fixture: SchemaTestDatabase;
  let ledger: UsageLedger;
  let reader: UsageReader;
  let team: string;

  const prompt = (overrides: Partial<InteractiveAttribution> = {}): InteractiveAttribution => ({
    teamId: team,
    actor: 'member-a',
    hostId: randomUUID(),
    hostName: 'Workstation',
    project: 'pi-kit',
    threadId: 'thread-1',
    operationId: randomUUID(),
    ...overrides,
  });
  const usage: UsageMeasurement = {
    lines: [
      { provider: 'openai', model: 'gpt', requests: 2, input: 10, output: 5, cacheRead: 1, cacheWrite: 0, cost: 0.5 },
      { provider: 'local', model: 'free', requests: 1, input: 7, output: 3, cacheRead: 0, cacheWrite: 0 },
      { provider: 'idle', model: 'none', requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ],
  };
  const operations = () =>
    fixture.seed`select team_id as team, source, actor, executor, project, host_id as host, thread_id as thread,
      operation_id as operation, job_id as job, attempt from remote_usage_operation order by dispatched_at, id`;
  const reports = () =>
    fixture.seed`select r.status, l.provider, l.model, l.requests::int, l.input::int, l.output::int,
      l.cache_read::int as "cacheRead", l.cache_write::int as "cacheWrite", l.cost_state as "costState",
      l.cost_usd::float8 as "costUsd"
      from remote_usage_report r left join remote_usage_line l on l.operation=r.operation order by l.provider`;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    const relay = await fixture.relay();
    ledger = new UsageLedger(new UsageLedgerRepository(relay), relay);
    reader = new UsageReader(new UsageRepository(), new RunnersFixture(fixture, relay).runners, relay);
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team cascade`;
    team = await fixture.team();
  });

  it('counts shared turns once in the team report, excluding Cloud dispatches and personal reports', async () => {
    const remote = prompt();
    await ledger.attributeInteractive(remote);
    const day = new Date().toISOString().slice(0, 10);
    const host = { id: remote.hostId, name: remote.hostName, teamId: team };
    const batch = [remote.operationId, randomUUID()].map((operationId) => ({ operationId, day, measurement: usage }));
    await Promise.all([ledger.recordLocal(host, batch), ledger.recordLocal(host, batch)]);
    await ledger.recordLocal({ ...host, id: randomUUID() }, batch);
    const range = { from: day, to: day, source: 'local' as const };
    const report = await reader.report(team, remote.actor, { ...range, scope: 'team' });
    expect(await operations()).toHaveLength(2);
    expect(report.coverage).toMatchObject({ operations: 1, measured: 1 });
    expect(report.totals).toMatchObject({ requests: 3, input: 17, output: 8 });
    expect(report.byActor).toEqual([]);
    expect(report.byProject).toEqual([]);
    expect(report.options.projects).not.toContain('');
    expect(report.byExecutor[0].executor).toBe('host:Workstation');
    expect(report.byModel.map((row) => row.model)).toContain('gpt');
    const own = await reader.report(team, remote.actor, { ...range, scope: 'mine' });
    expect(own.coverage.operations).toBe(0);
    expect(own.options.models).toEqual([]);
  });

  it('attributes an interactive operation once to the actor who dispatched it', async () => {
    const input = prompt({ hostName: 'h'.repeat(300) });
    await ledger.attributeInteractive(input);
    await ledger.attributeInteractive(input);
    expect(await operations()).toEqual([
      {
        team,
        source: 'interactive',
        actor: 'member-a',
        executor: `host:${'h'.repeat(195)}`,
        project: 'pi-kit',
        host: input.hostId,
        thread: 'thread-1',
        operation: input.operationId,
        job: null,
        attempt: null,
      },
    ]);
  });

  it('never lets another actor or team take over an attributed operation', async () => {
    const input = prompt();
    await ledger.attributeInteractive(input);
    const other = await fixture.team('Other');
    const used = new ConflictException('This operation ID was already used.');
    await expect(ledger.attributeInteractive({ ...input, actor: 'member-b' })).rejects.toThrow(used);
    await expect(ledger.attributeInteractive({ ...input, teamId: other })).rejects.toThrow(used);
    expect(await operations()).toHaveLength(1);
  });

  it('accepts one measurement per operation and classifies the cost of each line', async () => {
    const input = prompt();
    await ledger.attributeInteractive(input);
    expect(await ledger.measureInteractive(input.hostId, input.threadId, input.operationId, 'measured', usage)).toBe(
      true,
    );
    expect(await reports()).toEqual([
      {
        status: 'measured',
        provider: 'idle',
        model: 'none',
        requests: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        costState: 'zero',
        costUsd: null,
      },
      {
        status: 'measured',
        provider: 'local',
        model: 'free',
        requests: 1,
        input: 7,
        output: 3,
        cacheRead: 0,
        cacheWrite: 0,
        costState: 'unknown',
        costUsd: null,
      },
      {
        status: 'measured',
        provider: 'openai',
        model: 'gpt',
        requests: 2,
        input: 10,
        output: 5,
        cacheRead: 1,
        cacheWrite: 0,
        costState: 'estimated',
        costUsd: 0.5,
      },
    ]);
    expect(await ledger.measureInteractive(input.hostId, input.threadId, input.operationId, 'measured', usage)).toBe(
      false,
    );
    expect(await ledger.measureInteractive(input.hostId, input.threadId, input.operationId, 'unavailable')).toBe(false);
    expect(await reports()).toHaveLength(3);
  });

  it('records that a measurement is unavailable, once', async () => {
    const input = prompt();
    await ledger.attributeInteractive(input);
    expect(await ledger.measureInteractive(input.hostId, input.threadId, input.operationId, 'unavailable')).toBe(true);
    expect(await ledger.measureInteractive(input.hostId, input.threadId, input.operationId, 'measured')).toBe(false);
    expect(await ledger.measureInteractive(input.hostId, input.threadId, input.operationId, 'measured', usage)).toBe(
      false,
    );
    expect(await reports()).toMatchObject([{ status: 'unavailable', provider: null }]);
  });

  it('ignores usage reports for operations the relay did not attribute to that host', async () => {
    const input = prompt();
    await ledger.attributeInteractive(input);
    expect(await ledger.measureInteractive(randomUUID(), input.threadId, input.operationId, 'measured', usage)).toBe(
      false,
    );
    expect(await ledger.measureInteractive(input.hostId, 'thread-2', input.operationId, 'measured', usage)).toBe(false);
    expect(await ledger.measureInteractive(input.hostId, input.threadId, randomUUID(), 'measured', usage)).toBe(false);
    await fixture.seed`update remote_usage_operation
      set dispatched_at = now() - ${INTERACTIVE_USAGE_WINDOW_MS + 3_600_000 + 1000} * interval '1 millisecond'`;
    expect(await ledger.measureInteractive(input.hostId, input.threadId, input.operationId, 'measured', usage)).toBe(
      false,
    );
    await fixture.seed`update remote_usage_operation
      set dispatched_at = now() - ${INTERACTIVE_USAGE_WINDOW_MS + 3_600_000 - 60_000} * interval '1 millisecond'`;
    expect(await ledger.measureInteractive(input.hostId, input.threadId, input.operationId, 'measured', usage)).toBe(
      true,
    );
  });

  it('measures nothing while no team database is configured', async () => {
    const database = new CloudDatabase(new CloudConfig({}));
    const disabled = new UsageLedger(new UsageLedgerRepository(database), database);
    expect(await disabled.measureInteractive(randomUUID(), 'thread-1', randomUUID(), 'measured', usage)).toBe(false);
  });
});
