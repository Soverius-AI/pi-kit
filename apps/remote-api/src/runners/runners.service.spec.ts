import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { RunnerAdminController } from './runners.controller';
import { RunnersFixture } from './runners.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Runner administration', () => {
  let stage: RunnersFixture;
  let team: string;
  let group: string;

  const finished = async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.claim(runner);
    await stage.agent.complete(runner.input.credential, queued.id, stage.completion(1));
    return { runner: runner.id, job: queued.id };
  };
  const written = async () => {
    const [counts] = await stage.fixture.seed<
      { groups: number; enrollments: number; draining: number; approved: number; queued: number; audited: number }[]
    >`select (select count(*)::int from remote_runner_group) as groups,
        (select count(*)::int from remote_runner_enrollment) as enrollments,
        (select count(*)::int from remote_runner where draining) as draining,
        (select count(*)::int from remote_runner_job where approved_by is not null) as approved,
        (select count(*)::int from remote_runner_job where state in ('queued', 'cancelled')) as queued,
        (select count(*)::int from remote_team_audit) as audited`;
    return counts;
  };

  beforeAll(async () => {
    stage = await RunnersFixture.open();
  });

  afterAll(async () => {
    await stage.fixture.drop();
  });

  beforeEach(async () => {
    ({ team, group } = await stage.reset());
    stage.account.mockClear();
  });

  describe('owner writes', () => {
    const writes: [string, (actor: string, runner: string, job: string) => Promise<unknown>][] = [
      [
        'create a group',
        (actor) =>
          stage.runners.createGroup(team, actor, { name: 'Other', mode: 'machine', repositories: [], concurrency: 1 }),
      ],
      [
        'issue an enrollment',
        (actor) =>
          stage.runners.grant(team, actor, group, { name: 'late', platform: 'linux', arch: 'x64', labels: [] }),
      ],
      ['rotate pool credentials', (actor) => stage.runners.poolCredentials(team, actor, group)],
      ['drain a runner', (actor, runner) => stage.runners.control(team, actor, runner, 'drain')],
      ['publish a job', (actor, _runner, job) => stage.runners.publish(team, actor, job)],
    ];

    it.each(writes)('does not let an operator or a stranger %s', async (_name, write) => {
      const { runner, job } = await finished();
      const before = await written();
      await expect(write('operator-b', runner, job)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(write('stranger', runner, job)).rejects.toBeInstanceOf(NotFoundException);
      expect(await written()).toEqual(before);
      expect(stage.publish).not.toHaveBeenCalled();
    });

    it.each(writes)('does not let a person who stops being the owner mid-request %s', async (_name, write) => {
      const { runner, job } = await finished();
      const before = await written();
      const outcome = await stage.fixture.whileTeamLocked(
        team,
        () => write('owner-a', runner, job),
        async (tx) => {
          await tx`update remote_team_member set role='operator' where team_id=${team} and subject='owner-a'`;
          await tx`update remote_team_member set role='owner' where team_id=${team} and subject='operator-b'`;
        },
      );
      expect(outcome).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
      expect(await written()).toEqual(before);
      expect(stage.publish).not.toHaveBeenCalled();
    });
  });

  describe('team roles on the routes', () => {
    const read = (subject: string) => ({ cookies: subject });
    const write = (subject: string) => ({ cookies: subject, origin: 'https://cloud.example.test' });
    const routes = (api: RunnerAdminController, subject: string, job: string, runner: string) => ({
      reads: [() => api.dashboard(team, read(subject)), () => api.job(team, job, read(subject))],
      operations: [() => api.submit(team, write(subject), stage.spec()), () => api.cancel(team, job, write(subject))],
      administration: [
        () => api.group(team, write(subject), { name: 'Late', mode: 'machine', repositories: [], concurrency: 1 }),
        () => api.grant(team, group, write(subject), { name: 'late', platform: 'linux', arch: 'x64', labels: [] }),
        () => api.credentials(team, group, write(subject)),
        () => api.control(team, runner, 'drain', write(subject)),
        () => api.publish(team, job, write(subject)),
      ],
    });
    const scene = async (subject: string) => {
      const runner = await stage.machine();
      const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
      return routes(new RunnerAdminController(stage.runners), subject, queued.id, runner.id);
    };

    it('lets a viewer read runners but not submit, cancel or administer', async () => {
      const { reads, operations, administration } = await scene('viewer-c');
      const before = await written();
      for (const call of reads) await call();
      for (const call of [...operations, ...administration])
        await expect(call()).rejects.toBeInstanceOf(ForbiddenException);
      expect(await written()).toEqual(before);
    });

    it('lets an operator submit and cancel jobs but keeps enrollment, machines and publishing for owners', async () => {
      const { operations, administration } = await scene('operator-b');
      const before = await written();
      for (const call of operations) await call();
      for (const call of administration) await expect(call()).rejects.toBeInstanceOf(ForbiddenException);
      expect(await written()).toEqual({ ...before, queued: before.queued + 1, audited: before.audited + 2 });
      const api = new RunnerAdminController(stage.runners);
      await expect(api.submit(team, write('operator-b'), {})).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects people outside the team for reads and writes', async () => {
      const { reads, operations, administration } = await scene('stranger');
      const before = await written();
      for (const call of [...reads, ...operations, ...administration])
        await expect(call()).rejects.toBeInstanceOf(ForbiddenException);
      const api = new RunnerAdminController(stage.runners);
      await expect(api.dashboard(randomUUID(), read('owner-a'))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(api.dashboard('not-a-team', read('owner-a'))).rejects.toBeInstanceOf(BadRequestException);
      expect(await written()).toEqual(before);
    });

    it('checks the browser origin for every write and not for reads', async () => {
      const { reads, operations } = await scene('owner-a');
      stage.account.mockClear();
      for (const call of [...reads, ...operations]) await call();
      expect(stage.account.mock.calls.map(([, checked]) => checked)).toEqual([false, false, true, true]);
    });
  });
});
