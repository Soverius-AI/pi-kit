import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { UsageReader } from '../usage/usage-reader.service';
import { UsageRepository } from '../usage/usage.repository';
import { RunnerAgentController } from './runners.controller';
import { RunnersFixture } from './runners.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Runner queue repository', () => {
  let stage: RunnersFixture;
  let team: string;

  beforeAll(async () => {
    stage = await RunnersFixture.open();
  });

  afterAll(async () => {
    await stage.fixture.drop();
  });

  beforeEach(async () => {
    ({ team } = await stage.reset());
  });

  it('queues a job once per request', async () => {
    const first = stage.spec();
    const queued = await stage.runners.enqueue(team, 'operator-b', first);
    expect(await stage.runners.enqueue(team, 'operator-b', first)).toEqual(queued);
    await expect(stage.runners.enqueue(team, 'owner-a', first)).rejects.toThrow(
      new ConflictException('This request has already been used.'),
    );
    await expect(stage.runners.enqueue(team, 'operator-b', { ...first, title: 'Other' })).rejects.toThrow(
      new ConflictException('This request has already been used.'),
    );
    await expect(stage.runners.enqueue(team, 'operator-b', stage.spec({ repository: 'other/repo' }))).rejects.toThrow(
      new ConflictException('This repository is outside the runner group.'),
    );
    await expect(
      stage.runners.enqueue(team, 'operator-b', stage.spec({ groupId: randomUUID() })),
    ).rejects.toBeInstanceOf(NotFoundException);
    const pool = (
      await stage.runners.createGroup(team, 'owner-a', {
        name: 'Pool',
        mode: 'kubernetes',
        repositories: [RunnersFixture.REPOSITORY],
        concurrency: 1,
      })
    ).id;
    await expect(
      stage.runners.enqueue(team, 'operator-b', stage.spec({ groupId: pool, labels: ['gpu'] })),
    ).rejects.toThrow(new ConflictException('Select a Kubernetes group without extra labels.'));
    expect(await stage.job(queued.id)).toEqual({ state: 'queued', attempt: 0, result: null, pullRequest: null });
    expect((await stage.actions()).filter((action) => action === 'runner.job.queued')).toHaveLength(1);
    expect(await stage.fixture.seed`select requester, spec from remote_runner_job where id=${queued.id}`).toEqual([
      { requester: 'operator-b', spec: first },
    ]);
  });

  it('hands the oldest matching job to a runner with the team policy and attributes it', async () => {
    const runner = await stage.machine('builder', ['gpu']);
    expect(await stage.claim(runner)).toBeNull();
    const needsOther = await stage.runners.enqueue(team, 'operator-b', stage.spec({ labels: ['arm'] }));
    const first = stage.spec({ labels: ['gpu', 'linux'] });
    const queued = await stage.runners.enqueue(team, 'operator-b', first);
    await stage.runners.enqueue(team, 'owner-a', stage.spec());
    await stage.fixture
      .seed`update remote_runner_job set created_at = now() - interval '1 minute' where id=${needsOther.id}`;
    const { repository, commit, branch, title, instruction } = first;
    expect(await stage.claim(runner)).toEqual({
      id: queued.id,
      attempt: 1,
      heartbeatMs: Math.floor(stage.config.runnerLeaseMs / 3),
      work: { repository, commit, branch, title, instruction, ...RunnersFixture.POLICY },
    });
    expect(await stage.job(queued.id)).toMatchObject({ state: 'running', attempt: 1 });
    const [attempt] = await stage.attempts(queued.id);
    expect(attempt).toMatchObject({ number: 1, state: 'running', finished: false });
    expect(Math.abs(attempt.leaseMs - stage.config.runnerLeaseMs)).toBeLessThan(3000);
    expect(Math.abs(attempt.deadlineMs - 30 * 60_000)).toBeLessThan(3000);
    expect(
      await stage.fixture
        .seed`select source, actor, executor, project, job_id as job, attempt from remote_usage_operation`,
    ).toEqual([
      {
        source: 'runner',
        actor: 'operator-b',
        executor: 'runner:builder',
        project: RunnersFixture.REPOSITORY,
        job: queued.id,
        attempt: 1,
      },
    ]);
    expect((await stage.audit()).at(-1)).toEqual({ actor: runner.id, action: 'runner.job.claimed', target: queued.id });
    expect(await stage.claim(runner)).toBeNull();
    expect(
      await stage.fixture.seed`select last_seen is not null as seen from remote_runner where id=${runner.id}`,
    ).toEqual([{ seen: true }]);
    await expect(stage.agent.claim('unknown', RunnersFixture.CAPABLE)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('hands a runner only the key of the provider it names and leaves the job queued when none is approved', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.teams.policies.setKey(team, 'owner-a', 'anthropic', 'other-key');
    await expect(stage.agent.claim(runner.input.credential, { skillInstalls: true })).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    await expect(
      stage.agent.claim(runner.input.credential, { skillInstalls: true, provider: 'mistral' }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(await stage.job(queued.id)).toMatchObject({ state: 'queued', attempt: 0 });
    expect(await stage.attempts(queued.id)).toEqual([]);
    const claim = await stage.agent.claim(runner.input.credential, { skillInstalls: true, provider: 'anthropic' });
    expect(claim?.work.keys).toEqual({ anthropic: 'other-key' });
  });

  it('leaves the job queued for a runner that cannot install the skills the team requires', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.teams.policies.changeSkills(team, 'owner-a', {
      install: { name: 'lint', source: 'https://github.com/soverius/lint.git', commit: 'c'.repeat(40) },
    });
    await expect(stage.agent.claim(runner.input.credential, { skillInstalls: false })).rejects.toThrow(
      new ConflictException('Update this runner to support required team skill installations.'),
    );
    expect(await stage.job(queued.id)).toMatchObject({ state: 'queued', attempt: 0 });
    expect(await stage.attempts(queued.id)).toEqual([]);
    expect(await stage.claim(runner)).toMatchObject({ id: queued.id, work: { skillInstalls: [{ name: 'lint' }] } });
  });

  it('respects the concurrency of the group and gives one job to one runner', async () => {
    const machines = [await stage.machine('one'), await stage.machine('two'), await stage.machine('three')];
    const single = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    const raced = await Promise.all(machines.slice(0, 2).map((runner) => stage.claim(runner)));
    expect(raced.filter(Boolean)).toHaveLength(1);
    expect(await stage.attempts(single.id)).toHaveLength(1);
    await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.runners.enqueue(team, 'operator-b', stage.spec());
    const claims = [];
    for (const runner of machines) claims.push(await stage.claim(runner));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(
      await stage.fixture.seed`select count(*)::int as running from remote_runner_job where state='running'`,
    ).toEqual([{ running: 2 }]);
  });

  it('extends the lease only for the attempt that still owns the job', async () => {
    const runner = await stage.machine();
    const other = await stage.machine('other');
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.fixture.seed`update remote_runner_attempt set lease_until = now() + interval '1 second'`;
    await stage.agent.heartbeat(runner.input.credential, queued.id, 1);
    expect(Math.abs((await stage.attempts(queued.id))[0].leaseMs - stage.config.runnerLeaseMs)).toBeLessThan(3000);
    await stage.fixture.seed`update remote_runner_attempt set deadline = now() + interval '2 seconds'`;
    await stage.agent.heartbeat(runner.input.credential, queued.id, 1);
    expect((await stage.attempts(queued.id))[0].leaseMs).toBeLessThan(3000);
    const lost = new ConflictException('This attempt no longer owns the job.');
    await expect(stage.agent.heartbeat(runner.input.credential, queued.id, 2)).rejects.toThrow(lost);
    await expect(stage.agent.heartbeat(other.input.credential, queued.id, 1)).rejects.toThrow(lost);
    await stage.loseLease(queued.id);
    await expect(stage.agent.heartbeat(runner.input.credential, queued.id, 1)).rejects.toThrow(lost);
    await expect(stage.agent.heartbeat('unknown', queued.id, 1)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('records a completion with its usage and accepts only an identical retry', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    const done = stage.completion(1);
    await stage.agent.complete(runner.input.credential, queued.id, done);
    const { usage, ...result } = done.result;
    expect(usage).toBeDefined();
    expect(await stage.job(queued.id)).toMatchObject({ state: 'succeeded', attempt: 1, result });
    expect(await stage.attempts(queued.id)).toMatchObject([{ number: 1, state: 'succeeded', finished: true }]);
    expect(
      await stage.fixture.seed`select r.status, l.provider, l.model, l.requests::int, l.input::int, l.output::int,
        l.cache_read::int, l.cache_write::int, l.cost_state, l.cost_usd::float8
        from remote_usage_report r join remote_usage_line l on l.operation=r.operation`,
    ).toEqual([
      {
        status: 'measured',
        provider: 'openai',
        model: 'gpt',
        requests: 2,
        input: 10,
        output: 5,
        cache_read: 1,
        cache_write: 0,
        cost_state: 'estimated',
        cost_usd: 0.25,
      },
    ]);
    expect((await stage.audit()).at(-1)).toEqual({
      actor: runner.id,
      action: 'runner.job.succeeded',
      target: queued.id,
    });
    const written = (await stage.audit()).length;
    await stage.agent.complete(runner.input.credential, queued.id, done);
    expect(await stage.audit()).toHaveLength(written);
    expect(await stage.fixture.seed`select count(*)::int as lines from remote_usage_line`).toEqual([{ lines: 1 }]);
    await expect(
      stage.agent.complete(runner.input.credential, queued.id, stage.completion(1, 'failed')),
    ).rejects.toThrow(new ConflictException('This attempt no longer owns the job.'));
    expect(await stage.job(queued.id)).toMatchObject({ state: 'succeeded' });
  });

  it('refuses a stale completion without recording its result or usage', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.loseLease(queued.id);
    await expect(stage.agent.complete(runner.input.credential, queued.id, stage.completion(1))).rejects.toThrow(
      new ConflictException('This attempt no longer owns the job.'),
    );
    expect(await stage.job(queued.id)).toMatchObject({ state: 'running', result: null });
    expect(await stage.fixture.seed`select count(*)::int as reports from remote_usage_report`).toEqual([
      { reports: 0 },
    ]);
  });

  it('requeues a job whose lease was lost and fails it after three attempts', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    for (const number of [1, 2, 3]) {
      expect(await stage.claim(runner)).toMatchObject({
        id: queued.id,
        attempt: number,
      });
      await stage.loseLease(queued.id);
      await stage.runners.dashboard(team);
      expect(await stage.job(queued.id)).toMatchObject({ state: number < 3 ? 'queued' : 'failed', attempt: number });
    }
    expect(await stage.attempts(queued.id)).toMatchObject([
      { number: 1, state: 'lost', finished: true },
      { number: 2, state: 'lost', finished: true },
      { number: 3, state: 'lost', finished: true },
    ]);
    expect(await stage.claim(runner)).toBeNull();
    expect(await stage.fixture.seed`select count(*)::int as operations from remote_usage_operation`).toEqual([
      { operations: 3 },
    ]);
  });

  it('puts a released job back in the queue for another runner without spending one of its three attempts', async () => {
    const runner = await stage.machine();
    const other = await stage.machine('other');
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.agent.release(runner.input.credential, { id: queued.id, attempt: 1 });
    expect(await stage.job(queued.id)).toMatchObject({ state: 'queued', attempt: 1, result: null });
    expect(await stage.attempts(queued.id)).toMatchObject([{ number: 1, state: 'released', finished: true }]);
    expect((await stage.audit()).at(-1)).toEqual({
      actor: runner.id,
      action: 'runner.job.released',
      target: queued.id,
    });
    for (const number of [2, 3, 4]) {
      expect(await stage.claim(other)).toMatchObject({ id: queued.id, attempt: number });
      await stage.loseLease(queued.id);
      await stage.runners.dashboard(team);
      expect(await stage.job(queued.id)).toMatchObject({ state: number < 4 ? 'queued' : 'failed', attempt: number });
    }
    expect((await stage.attempts(queued.id)).map(({ state }) => state)).toEqual(['released', 'lost', 'lost', 'lost']);
    expect((await stage.runners.detail(team, queued.id)).outcomes.failure).toBeUndefined();
  });

  it('does not offer a job back to the runner that released it', async () => {
    const runner = await stage.machine();
    const other = await stage.machine('other');
    const unread = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.fixture
      .seed`update remote_runner_job set created_at = now() - interval '1 minute' where id=${unread.id}`;
    const next = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    expect(await stage.claim(runner)).toMatchObject({ id: unread.id, attempt: 1 });
    await stage.agent.release(runner.input.credential, { id: unread.id, attempt: 1 });
    expect(await stage.claim(runner)).toMatchObject({ id: next.id, attempt: 1 });
    await stage.agent.complete(runner.input.credential, next.id, stage.completion(1));
    expect(await stage.claim(runner)).toBeNull();
    expect(await stage.claim(other)).toMatchObject({ id: unread.id, attempt: 2 });
  });

  it('fails a job no remaining runner can read and says why', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.agent.release(runner.input.credential);
    expect(await stage.job(queued.id)).toMatchObject({ state: 'failed', attempt: 1, result: null });
    expect(await stage.attempts(queued.id)).toMatchObject([{ number: 1, state: 'released', finished: true }]);
    expect((await stage.audit()).slice(-2)).toEqual([
      { actor: runner.id, action: 'runner.job.released', target: queued.id },
      { actor: runner.id, action: 'runner.job.unreadable', target: queued.id },
    ]);
    expect(await stage.claim(runner)).toBeNull();
    const detail = await stage.runners.detail(team, queued.id);
    expect(detail).toMatchObject({ state: 'failed', result: null });
    expect(detail.outcomes.failure).toEqual({
      code: 'runner.job-unreadable',
      message: 'No runner in this group could read this job. Update the runners and queue it again.',
    });
    const today = new Date().toISOString().slice(0, 10);
    const report = await new UsageReader(new UsageRepository(), stage.runners, stage.relay).report(team, 'owner-a', {
      scope: 'team',
      from: today,
      to: today,
    });
    expect(report.coverage).toEqual({ operations: 0, measured: 0, pending: 0, missing: 0 });
    expect(report.runners).toMatchObject({ jobs: 1, attempts: 0, byState: { failed: 1 }, stops: [] });
    expect(report.runners?.failedOrCancelled).toMatchObject({ jobs: 1, attempts: 0 });
  });

  it('fails a job three runners released even while another could still take it', async () => {
    const refusing = [await stage.machine('one'), await stage.machine('two'), await stage.machine('three')];
    const last = await stage.machine('four');
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    for (const [index, runner] of refusing.entries()) {
      expect(await stage.job(queued.id)).toMatchObject({ state: 'queued', attempt: index });
      await stage.claim(runner);
      await stage.agent.release(runner.input.credential, { id: queued.id, attempt: index + 1 });
    }
    expect(await stage.job(queued.id)).toMatchObject({ state: 'failed', attempt: 3 });
    expect(await stage.claim(last)).toBeNull();
    expect((await stage.actions()).filter((action) => action === 'runner.job.unreadable')).toHaveLength(1);
  });

  it('does not keep a released job waiting for a runner that is revoked or lacks its labels', async () => {
    const runner = await stage.machine('gpu', ['gpu']);
    await stage.machine('plain');
    const revoked = await stage.machine('revoked', ['gpu']);
    await stage.runners.control(team, 'owner-a', revoked.id, 'revoke');
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec({ labels: ['gpu'] }));
    await stage.claim(runner);
    await stage.agent.release(runner.input.credential);
    expect(await stage.job(queued.id)).toMatchObject({ state: 'failed', attempt: 1 });
    const waiting = await stage.runners.enqueue(team, 'operator-b', stage.spec({ labels: ['gpu'] }));
    await stage.machine('second', ['gpu']);
    await stage.claim(runner);
    await stage.agent.release(runner.input.credential);
    expect(await stage.job(waiting.id)).toMatchObject({ state: 'queued', attempt: 1 });
  });

  it('releases a claim once however often the runner repeats the call', async () => {
    const runner = await stage.machine();
    const other = await stage.machine('other');
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    const lease = { id: queued.id, attempt: 1 };
    await stage.agent.release(runner.input.credential, lease);
    const written = (await stage.audit()).length;
    await stage.agent.release(runner.input.credential, lease);
    await stage.agent.release(runner.input.credential);
    expect(await stage.audit()).toHaveLength(written);
    expect(await stage.attempts(queued.id)).toMatchObject([{ number: 1, state: 'released' }]);
    expect(await stage.claim(other)).toMatchObject({ id: queued.id, attempt: 2 });
    await stage.agent.release(runner.input.credential, lease);
    expect(await stage.job(queued.id)).toMatchObject({ state: 'running', attempt: 2 });
    expect(await stage.audit()).toHaveLength(written + 1);
  });

  it.each([
    ['a lease without its attempt', (id: string) => ({ lease: { id } })],
    ['a lease without its job', () => ({ lease: { attempt: 1 } })],
    ['an attempt that is not a positive integer', (id: string) => ({ lease: { id, attempt: 0 } })],
    ['a job that is not an identifier', () => ({ lease: { id: 'job', attempt: 1 } })],
    ['a field it does not know', (id: string) => ({ lease: { id, attempt: 1 }, force: true })],
  ])('refuses a release that names %s and keeps the claim', async (_name, body) => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    const api = new RunnerAgentController(stage.agent);
    const refusal = (() => {
      try {
        return api.release(`Bearer ${runner.input.credential}`, body(queued.id));
      } catch (error) {
        return error;
      }
    })();
    expect(refusal).toBeInstanceOf(BadRequestException);
    expect(() => api.release('Bearer short', {})).toThrow(UnauthorizedException);
    expect(await stage.job(queued.id)).toMatchObject({ state: 'running', attempt: 1 });
    await api.release(`Bearer ${runner.input.credential}`, undefined);
    expect(await stage.attempts(queued.id)).toMatchObject([{ number: 1, state: 'released' }]);
  });

  it('releases whatever the runner holds when it cannot name the job', async () => {
    const runner = await stage.machine();
    const other = await stage.machine('other');
    await stage.agent.release(runner.input.credential);
    const held = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    const foreign = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.claim(other);
    await stage.agent.release(runner.input.credential);
    expect(await stage.job(held.id)).toMatchObject({ state: 'queued', attempt: 1 });
    expect(await stage.attempts(held.id)).toMatchObject([{ number: 1, state: 'released', finished: true }]);
    expect(await stage.job(foreign.id)).toMatchObject({ state: 'running', attempt: 1 });
    expect((await stage.actions()).filter((action) => action === 'runner.job.released')).toHaveLength(1);
    await expect(stage.agent.release('unknown')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('changes nothing when the releasing runner no longer owns the attempt', async () => {
    const runner = await stage.machine();
    const other = await stage.machine('other');
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.loseLease(queued.id);
    const superseded = new ConflictException('This attempt no longer owns the job.');
    await expect(stage.agent.release(runner.input.credential, { id: queued.id, attempt: 1 })).rejects.toThrow(
      superseded,
    );
    await stage.agent.release(runner.input.credential);
    expect(await stage.attempts(queued.id)).toMatchObject([{ number: 1, state: 'running' }]);
    expect(await stage.claim(other)).toMatchObject({ id: queued.id, attempt: 2 });
    await expect(stage.agent.release(runner.input.credential, { id: queued.id, attempt: 1 })).rejects.toThrow(
      superseded,
    );
    await expect(stage.agent.release(runner.input.credential, { id: queued.id, attempt: 2 })).rejects.toThrow(
      superseded,
    );
    await expect(stage.agent.release(other.input.credential, { id: queued.id, attempt: 3 })).rejects.toThrow(
      superseded,
    );
    await stage.agent.release(runner.input.credential);
    expect(await stage.job(queued.id)).toMatchObject({ state: 'running', attempt: 2 });
    expect(await stage.attempts(queued.id)).toMatchObject([
      { number: 1, state: 'lost' },
      { number: 2, state: 'running' },
    ]);
    await stage.agent.heartbeat(other.input.credential, queued.id, 2);
    expect(await stage.actions()).not.toContain('runner.job.released');
  });

  it('hands a job released by one runner to exactly one of the runners racing for it', async () => {
    const holder = await stage.machine('holder');
    const rivals = [await stage.machine('one'), await stage.machine('two')];
    for (const round of [1, 2, 3, 4]) {
      const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
      const lease = { id: queued.id, attempt: 1 };
      expect(await stage.claim(holder)).toMatchObject(lease);
      const [, , ...raced] = await Promise.all([
        stage.agent.release(holder.input.credential, lease),
        stage.agent.release(holder.input.credential, round % 2 ? lease : undefined),
        ...rivals.map((rival) => stage.claim(rival)),
      ]);
      const taken = raced.filter(Boolean);
      expect(taken.length).toBeLessThanOrEqual(1);
      expect(await stage.attempts(queued.id)).toMatchObject(
        taken.length
          ? [
              { number: 1, state: 'released' },
              { number: 2, state: 'running' },
            ]
          : [{ number: 1, state: 'released' }],
      );
      expect(await stage.job(queued.id)).toMatchObject(
        taken.length ? { state: 'running', attempt: 2 } : { state: 'queued', attempt: 1 },
      );
      expect(
        (await stage.audit()).filter(({ action, target }) => action === 'runner.job.released' && target === queued.id),
      ).toHaveLength(1);
      await stage.runners.cancel(team, 'operator-b', queued.id);
    }
  });

  it('lets the runner that took over an expired lease keep the job while the old one releases', async () => {
    const holder = await stage.machine('holder');
    const successor = await stage.machine('successor');
    for (const named of [true, false]) {
      const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
      const lease = { id: queued.id, attempt: 1 };
      await stage.claim(holder);
      await stage.loseLease(queued.id);
      const [released, claimed] = await Promise.allSettled([
        stage.agent.release(holder.input.credential, named ? lease : undefined),
        stage.claim(successor),
      ]);
      expect(released.status).toBe(named ? 'rejected' : 'fulfilled');
      expect(claimed).toMatchObject({ status: 'fulfilled', value: { id: queued.id, attempt: 2 } });
      expect(await stage.attempts(queued.id)).toMatchObject([
        { number: 1, state: 'lost' },
        { number: 2, state: 'running' },
      ]);
      await stage.runners.cancel(team, 'operator-b', queued.id);
    }
    expect(await stage.actions()).not.toContain('runner.job.released');
  });

  it('cancels a queued or running job once', async () => {
    const runner = await stage.machine();
    const running = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    const waiting = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.runners.cancel(team, 'operator-b', running.id);
    await stage.runners.cancel(team, 'operator-b', waiting.id);
    expect(await stage.job(running.id)).toMatchObject({ state: 'cancelled' });
    expect(await stage.attempts(running.id)).toMatchObject([{ state: 'cancelled', finished: true }]);
    expect(await stage.job(waiting.id)).toMatchObject({ state: 'cancelled' });
    await expect(stage.runners.cancel(team, 'operator-b', running.id)).rejects.toThrow(
      new ConflictException('This job has already ended.'),
    );
    await expect(stage.runners.cancel(team, 'operator-b', randomUUID())).rejects.toThrow(
      new NotFoundException('Runner job not found.'),
    );
    await expect(stage.agent.complete(runner.input.credential, running.id, stage.completion(1))).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect((await stage.actions()).filter((action) => action === 'runner.job.cancelled')).toHaveLength(2);
  });

  it('cancels the attempt a runner claims while the cancellation is in flight', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    const readPolicy = stage.teams.policies.get.bind(stage.teams.policies);
    let proceed: () => void = () => undefined;
    const cancelling = new Promise<void>((resolve) => (proceed = resolve));
    let claim: Promise<unknown> = Promise.resolve();
    await new Promise<void>((claimed) => {
      vi.spyOn(stage.teams.policies, 'get').mockImplementationOnce(async (...lookup) => {
        claimed();
        await cancelling;
        return readPolicy(...lookup);
      });
      claim = stage.claim(runner);
    });
    const cancel = stage.runners.cancel(team, 'operator-b', queued.id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    proceed();
    expect(await claim).toMatchObject({ id: queued.id, attempt: 1 });
    await cancel;
    expect(await stage.job(queued.id)).toMatchObject({ state: 'cancelled', result: null });
    expect(await stage.attempts(queued.id)).toMatchObject([{ number: 1, state: 'cancelled', finished: true }]);
    await expect(stage.agent.complete(runner.input.credential, queued.id, stage.completion(1))).rejects.toThrow(
      new ConflictException('This attempt no longer owns the job.'),
    );
    expect(await stage.job(queued.id)).toMatchObject({ state: 'cancelled', result: null });
  });

  it('keeps a job cancelled when an attempt that outlived the cancellation completes', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.fixture.seed`update remote_runner_job set state='cancelled' where id=${queued.id}`;
    await expect(stage.agent.complete(runner.input.credential, queued.id, stage.completion(1))).rejects.toThrow(
      new ConflictException('This attempt no longer owns the job.'),
    );
    expect(await stage.job(queued.id)).toMatchObject({ state: 'cancelled', result: null });
    expect(await stage.attempts(queued.id)).toMatchObject([{ number: 1, state: 'running', finished: false }]);
    expect(await stage.fixture.seed`select count(*)::int as reports from remote_usage_report`).toEqual([
      { reports: 0 },
    ]);
  });

  describe('publishing', () => {
    const succeeded = async () => {
      const runner = await stage.machine();
      const first = stage.spec();
      const queued = await stage.runners.enqueue(team, 'operator-b', first);
      await stage.claim(runner);
      await stage.agent.complete(runner.input.credential, queued.id, stage.completion(1, 'succeeded', false));
      return { id: queued.id, spec: first };
    };
    const published = (id: string) =>
      stage.fixture.seed`select approved_by, approved_at is not null as approved, publish_claim, pull_request
        from remote_runner_job where id=${id}`;
    const publications = async () =>
      (await stage.actions()).filter((action) => action.startsWith('runner.job.publish'));

    it('publishes the reviewed changes of a successful job once', async () => {
      const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
      await expect(stage.runners.publish(team, 'owner-a', queued.id)).rejects.toThrow(
        new ConflictException('This job has no successful changes to publish.'),
      );
      await stage.runners.cancel(team, 'operator-b', queued.id);
      const job = await succeeded();
      stage.publish.mockResolvedValue('https://git.example.test/pr/1');
      expect(await stage.runners.publish(team, 'owner-a', job.id)).toEqual({ url: 'https://git.example.test/pr/1' });
      expect(stage.publish.mock.calls).toEqual([[team, job.id, job.spec, 'diff --git a/x b/x']]);
      expect(await stage.runners.publish(team, 'owner-a', job.id)).toEqual({ url: 'https://git.example.test/pr/1' });
      expect(stage.publish).toHaveBeenCalledTimes(1);
      expect(await published(job.id)).toEqual([
        { approved_by: 'owner-a', approved: true, publish_claim: null, pull_request: 'https://git.example.test/pr/1' },
      ]);
      expect(await publications()).toEqual(['runner.job.publish.approved', 'runner.job.published']);
    });

    it('gives the claim back when publishing fails, so the owner can retry', async () => {
      const job = await succeeded();
      stage.publish.mockRejectedValueOnce(new ConflictException('The pinned commit is outside the current base.'));
      await expect(stage.runners.publish(team, 'owner-a', job.id)).rejects.toThrow('The pinned commit is outside');
      expect(await published(job.id)).toMatchObject([
        { approved_by: 'owner-a', publish_claim: null, pull_request: null },
      ]);
      stage.publish.mockResolvedValueOnce('https://git.example.test/pr/2');
      expect(await stage.runners.publish(team, 'owner-a', job.id)).toEqual({ url: 'https://git.example.test/pr/2' });
      expect(await publications()).toEqual([
        'runner.job.publish.approved',
        'runner.job.publish.failed',
        'runner.job.publish.approved',
        'runner.job.published',
      ]);
    });

    it('lets one publication run at a time and hands an abandoned one over after five minutes', async () => {
      const job = await succeeded();
      let finish: (url: string) => void = () => undefined;
      stage.publish.mockImplementationOnce(() => new Promise<string>((resolve) => (finish = resolve)));
      const slow = stage.runners.publish(team, 'owner-a', job.id);
      await vi.waitFor(() => expect(stage.publish).toHaveBeenCalledTimes(1));
      await expect(stage.runners.publish(team, 'owner-a', job.id)).rejects.toThrow(
        new ConflictException('This job is already being published.'),
      );
      await stage.fixture.seed`update remote_runner_job set publish_claimed_at = now() - interval '6 minutes'`;
      stage.publish.mockResolvedValueOnce('https://git.example.test/pr/3');
      expect(await stage.runners.publish(team, 'owner-a', job.id)).toEqual({ url: 'https://git.example.test/pr/3' });
      finish('https://git.example.test/pr/late');
      await expect(slow).rejects.toThrow(new ConflictException('Publication ownership expired.'));
      expect(await published(job.id)).toMatchObject([
        { publish_claim: null, pull_request: 'https://git.example.test/pr/3' },
      ]);
      expect(await publications()).toEqual([
        'runner.job.publish.approved',
        'runner.job.publish.approved',
        'runner.job.published',
      ]);
    });
  });
});
