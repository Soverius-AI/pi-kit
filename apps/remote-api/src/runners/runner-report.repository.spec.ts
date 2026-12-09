import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { UsageReader } from '../usage/usage-reader.service';
import { UsageRepository } from '../usage/usage.repository';
import { RunnersFixture } from './runners.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Runner report repository', () => {
  let stage: RunnersFixture;
  let team: string;
  let group: string;

  beforeAll(async () => {
    stage = await RunnersFixture.open();
  });

  afterAll(async () => {
    await stage.fixture.drop();
  });

  beforeEach(async () => {
    ({ team, group } = await stage.reset());
  });

  it('keeps a released attempt out of usage and reliability and shows it in the job history', async () => {
    const runner = await stage.machine();
    const other = await stage.machine('other');
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.agent.release(runner.input.credential);
    await stage.claim(other);
    await stage.agent.complete(other.input.credential, queued.id, stage.completion(2));
    expect(
      await stage.fixture.seed`select o.attempt, r.status from remote_usage_operation o
        left join remote_usage_report r on r.operation=o.id order by o.attempt`,
    ).toEqual([
      { attempt: 1, status: 'released' },
      { attempt: 2, status: 'measured' },
    ]);
    const detail = await stage.runners.detail(team, queued.id);
    expect(detail.attempts).toMatchObject([
      { attempt: 1, runner: 'builder', state: 'released', usage: null },
      { attempt: 2, runner: 'other', state: 'succeeded', coverage: 'measured', stop: 'succeeded' },
    ]);
    expect(detail.attempts[0].coverage).toBeUndefined();
    expect(detail.attempts[0].stop).toBeUndefined();
    const today = new Date().toISOString().slice(0, 10);
    const usage = new UsageReader(new UsageRepository(), stage.runners, stage.relay);
    const report = await usage.report(team, 'owner-a', { scope: 'team', from: today, to: today });
    expect(report.coverage).toEqual({ operations: 1, measured: 1, pending: 0, missing: 0 });
    expect(report.runners).toMatchObject({ jobs: 1, attempts: 1, retriedJobs: 0 });
    expect(report.runners?.stops).toEqual([{ category: 'succeeded', attempts: 1 }]);
    expect(report.runners?.approved).toMatchObject({ attempts: 0 });
    expect(report.runners?.awaitingApproval).toMatchObject({ attempts: 1, measuredAttempts: 1, missingAttempts: 0 });
    expect((await usage.csv(team, { scope: 'team', from: today, to: today })).rows.map((row) => row.attempt)).toEqual([
      2,
    ]);
  });

  it('shows a job with its attempts, measured usage and timing', async () => {
    const runner = await stage.machine();
    const first = stage.spec();
    const queued = await stage.runners.enqueue(team, 'operator-b', first);
    await stage.claim(runner);
    await stage.loseLease(queued.id);
    await stage.claim(runner);
    const done = stage.completion(2);
    await stage.agent.complete(runner.input.credential, queued.id, done);
    const detail = await stage.runners.detail(team, queued.id);
    const { usage, ...result } = done.result;
    expect(usage).toBeDefined();
    expect(detail).toMatchObject({
      id: queued.id,
      groupId: group,
      repository: RunnersFixture.REPOSITORY,
      commit: 'a'.repeat(40),
      branch: 'main',
      title: 'Fix it',
      labels: [],
      state: 'succeeded',
      attempt: 2,
      pullRequest: null,
      instruction: 'Do the work.',
      result,
    });
    expect(detail.attempts).toHaveLength(2);
    expect(detail.attempts[0]).toMatchObject({ attempt: 1, runner: 'builder', state: 'lost' });
    expect(detail.attempts[1]).toMatchObject({ attempt: 2, runner: 'builder', state: 'succeeded' });
    expect(JSON.stringify(detail.attempts[1])).toContain('0.25');
    expect(detail.timing.queuedAt).toBe(detail.createdAt);
    expect(detail.timing.firstClaimedAt).toEqual(expect.any(String));
    expect(detail.timing.finishedAt).toEqual(expect.any(String));
    expect(detail.timing.approvedAt).toBeNull();
    expect(detail.outcomes).toBeDefined();
    await expect(stage.runners.detail(team, randomUUID())).rejects.toThrow(
      new NotFoundException('Runner job not found.'),
    );
    const other = await stage.fixture.team('Other', { 'owner-a': 'owner' });
    await expect(stage.runners.detail(other, queued.id)).rejects.toBeInstanceOf(NotFoundException);
  });
});
