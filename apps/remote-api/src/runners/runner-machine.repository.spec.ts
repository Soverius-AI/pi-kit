import { ConflictException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Digest } from '../app/digest';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { RunnersFixture } from './runners.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Runner machine repository', () => {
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

  it('creates a group once per name and audits it', async () => {
    expect(await stage.audit()).toEqual([{ actor: 'owner-a', action: 'runner.group.created', target: group }]);
    await expect(
      stage.runners.createGroup(team, 'owner-a', {
        name: 'Machines',
        mode: 'kubernetes',
        repositories: [],
        concurrency: 1,
      }),
    ).rejects.toThrow(new ConflictException('This team already has a runner group with that name.'));
    expect(await stage.fixture.seed`select name, mode, repositories, concurrency from remote_runner_group`).toEqual([
      { name: 'Machines', mode: 'machine', repositories: [RunnersFixture.REPOSITORY], concurrency: 2 },
    ]);
  });

  it('issues a fifteen-minute enrollment token for a machine group', async () => {
    await stage.fixture
      .seed`insert into remote_runner_enrollment (digest, group_id, name, platform, arch, labels, expires_at)
      values ('stale', ${group}, 'old', 'linux', 'x64', '{}', now() - interval '1 second')`;
    const grant = await stage.runners.grant(team, 'owner-a', group, {
      name: 'builder',
      platform: 'linux',
      arch: 'x64',
      labels: ['gpu'],
    });
    const minutes = (Date.parse(grant.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14.5);
    expect(minutes).toBeLessThan(15.5);
    expect(
      await stage.fixture.seed`select digest, name, platform, arch, labels, runner_id from remote_runner_enrollment`,
    ).toEqual([
      {
        digest: Digest.sha256(grant.token),
        name: 'builder',
        platform: 'linux',
        arch: 'x64',
        labels: ['gpu'],
        runner_id: null,
      },
    ]);
    expect((await stage.audit()).at(-1)).toEqual({
      actor: 'owner-a',
      action: 'runner.enrollment.issued',
      target: group,
    });
    const input = { name: 'x', platform: 'linux' as const, arch: 'x64' as const, labels: [] };
    await expect(stage.runners.grant(team, 'owner-a', randomUUID(), input)).rejects.toThrow(
      new NotFoundException('Runner group not found.'),
    );
    const other = await stage.fixture.team('Other', { 'owner-a': 'owner' });
    await expect(stage.runners.grant(other, 'owner-a', group, input)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('enrolls a machine once per token and installation', async () => {
    const grant = await stage.runners.grant(team, 'owner-a', group, {
      name: 'builder',
      platform: 'linux',
      arch: 'x64',
      labels: ['gpu', 'linux'],
    });
    const input = stage.registration();
    await expect(stage.agent.enroll(grant.token, stage.registration('darwin'))).rejects.toThrow(
      new UnauthorizedException('Enrollment credential is invalid or expired.'),
    );
    const runner = await stage.agent.enroll(grant.token, input);
    expect(runner.credential).toBe(input.credential);
    expect(
      await stage.fixture
        .seed`select id, group_id, installation, name, platform, arch, labels, version, digest, expires_at,
        draining, revoked from remote_runner`,
    ).toEqual([
      {
        id: runner.id,
        group_id: group,
        installation: input.installation,
        name: 'builder',
        platform: 'linux',
        arch: 'x64',
        labels: ['gpu', 'linux', 'x64'],
        version: '1.2.3',
        digest: Digest.sha256(input.credential),
        expires_at: null,
        draining: false,
        revoked: false,
      },
    ]);
    expect((await stage.audit()).at(-1)).toEqual({ actor: runner.id, action: 'runner.enrolled', target: group });
    expect(await stage.agent.enroll(grant.token, input)).toEqual(runner);
    await expect(stage.agent.enroll(grant.token, stage.registration())).rejects.toThrow(
      new UnauthorizedException('Enrollment token has already been used.'),
    );
    const second = await stage.runners.grant(team, 'owner-a', group, {
      name: 'b',
      platform: 'linux',
      arch: 'x64',
      labels: [],
    });
    await expect(stage.agent.enroll(second.token, input)).rejects.toThrow(
      new ConflictException('This installation has already joined the group.'),
    );
    await stage.fixture.seed`update remote_runner_enrollment set expires_at = now()`;
    await expect(stage.agent.enroll(second.token, stage.registration())).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(stage.agent.enroll('unknown', stage.registration())).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rotates pool credentials and enrolls short-lived Kubernetes runners', async () => {
    await expect(stage.runners.poolCredentials(team, 'owner-a', group)).rejects.toThrow(
      new ConflictException('This group is for machines.'),
    );
    const pool = (
      await stage.runners.createGroup(team, 'owner-a', {
        name: 'Pool',
        mode: 'kubernetes',
        repositories: [RunnersFixture.REPOSITORY],
        concurrency: 3,
      })
    ).id;
    await expect(
      stage.runners.grant(team, 'owner-a', pool, { name: 'x', platform: 'linux', arch: 'x64', labels: [] }),
    ).rejects.toThrow(new ConflictException('Use Kubernetes pool setup for this group.'));
    const credentials = await stage.runners.poolCredentials(team, 'owner-a', pool);
    expect(
      await stage.fixture.seed`select bootstrap_digest, metrics_digest from remote_runner_group where id=${pool}`,
    ).toEqual([
      { bootstrap_digest: Digest.sha256(credentials.bootstrap), metrics_digest: Digest.sha256(credentials.metrics) },
    ]);
    expect((await stage.audit()).at(-1)).toEqual({
      actor: 'owner-a',
      action: 'runner.pool.credentials.rotated',
      target: pool,
    });
    const input = stage.registration('linux', 'arm64');
    const runner = await stage.agent.enroll(credentials.bootstrap, input, pool);
    expect(
      await stage.fixture.seed`select name, labels, round(extract(epoch from expires_at - now()) / 60)::int as minutes
        from remote_runner where id=${runner.id}`,
    ).toEqual([{ name: 'pool-runner', labels: ['linux', 'arm64'], minutes: 40 }]);
    expect(await stage.agent.enroll(credentials.bootstrap, input, pool)).toEqual(runner);
    await expect(
      stage.agent.enroll(credentials.bootstrap, { ...input, credential: 'another-credential' }, pool),
    ).rejects.toThrow(new ConflictException('This installation has already joined the group.'));
    await expect(stage.agent.enroll(credentials.bootstrap, stage.registration('darwin'), pool)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(stage.agent.enroll(credentials.metrics, stage.registration(), pool)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(stage.agent.enroll(credentials.bootstrap, stage.registration(), group)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('reports how many pool runners the queue can use', async () => {
    const pool = (
      await stage.runners.createGroup(team, 'owner-a', {
        name: 'Pool',
        mode: 'kubernetes',
        repositories: [RunnersFixture.REPOSITORY],
        concurrency: 2,
      })
    ).id;
    const credentials = await stage.runners.poolCredentials(team, 'owner-a', pool);
    expect(await stage.agent.queue(pool, credentials.metrics)).toEqual({ queue: 0 });
    for (let index = 0; index < 3; index++)
      await stage.runners.enqueue(team, 'operator-b', stage.spec({ groupId: pool }));
    expect(await stage.agent.queue(pool, credentials.metrics)).toEqual({ queue: 2 });
    const runner = stage.registration();
    await stage.agent.enroll(credentials.bootstrap, runner, pool);
    await stage.agent.claim(runner.credential, RunnersFixture.CAPABLE);
    expect(await stage.agent.queue(pool, credentials.metrics)).toEqual({ queue: 1 });
    await expect(stage.agent.queue(pool, credentials.bootstrap)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(stage.agent.queue(group, credentials.metrics)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('drains, resumes and revokes a runner', async () => {
    const runner = await stage.machine();
    const queued = await stage.runners.enqueue(team, 'operator-b', stage.spec());
    await stage.runners.control(team, 'owner-a', runner.id, 'drain');
    expect(await stage.claim(runner)).toBeNull();
    await stage.runners.control(team, 'owner-a', runner.id, 'resume');
    expect(await stage.claim(runner)).toMatchObject({ id: queued.id });
    await stage.runners.control(team, 'owner-a', runner.id, 'revoke');
    expect(await stage.job(queued.id)).toMatchObject({ state: 'queued', attempt: 1 });
    expect(await stage.attempts(queued.id)).toMatchObject([{ state: 'lost' }]);
    await expect(stage.claim(runner)).rejects.toBeInstanceOf(UnauthorizedException);
    const missing = new NotFoundException('Runner not found.');
    await expect(stage.runners.control(team, 'owner-a', runner.id, 'resume')).rejects.toThrow(missing);
    await expect(stage.runners.control(team, 'owner-a', randomUUID(), 'drain')).rejects.toThrow(missing);
    const other = await stage.fixture.team('Other', { 'owner-a': 'owner' });
    const second = await stage.machine('second');
    await expect(stage.runners.control(other, 'owner-a', second.id, 'drain')).rejects.toThrow(missing);
    expect((await stage.audit()).filter(({ action }) => /^runner\.(drain|resume|revoke)$/.test(action))).toEqual([
      { actor: 'owner-a', action: 'runner.drain', target: runner.id },
      { actor: 'owner-a', action: 'runner.resume', target: runner.id },
      { actor: 'owner-a', action: 'runner.revoke', target: runner.id },
    ]);
  });

  it('summarises groups, runners and jobs on the dashboard', async () => {
    await stage.runners.createGroup(team, 'owner-a', {
      name: 'alpha',
      mode: 'machine',
      repositories: [],
      concurrency: 1,
    });
    const waiting = await stage.machine('waiting');
    const busy = await stage.machine('busy');
    const offline = await stage.machine('offline');
    const draining = await stage.machine('draining');
    const revoked = await stage.machine('revoked');
    const older = await stage.runners.enqueue(team, 'operator-b', stage.spec({ title: 'Older' }));
    await stage.fixture
      .seed`update remote_runner_job set created_at = now() - interval '1 minute' where id=${older.id}`;
    await stage.claim(busy);
    const newer = await stage.runners.enqueue(team, 'operator-b', stage.spec({ title: 'Newer' }));
    await stage.claim(offline);
    await stage.fixture.seed`update remote_runner set last_seen = now() - interval '66 seconds' where id=${offline.id}`;
    await stage.runners.control(team, 'owner-a', draining.id, 'drain');
    await stage.runners.control(team, 'owner-a', revoked.id, 'revoke');
    const dashboard = await stage.runners.dashboard(team);
    const listedRunners: Record<string, unknown>[] = dashboard.runners;
    expect(dashboard.groups).toEqual([
      { id: expect.any(String), name: 'alpha', mode: 'machine', repositories: [], concurrency: 1 },
      { id: group, name: 'Machines', mode: 'machine', repositories: [RunnersFixture.REPOSITORY], concurrency: 2 },
    ]);
    const status = Object.fromEntries(listedRunners.map((runner) => [runner['name'], runner['status']]));
    expect(status).toEqual({
      waiting: 'waiting',
      busy: 'busy',
      offline: 'offline',
      draining: 'draining',
      revoked: 'revoked',
    });
    const listed = listedRunners.find((runner) => runner['id'] === busy.id);
    expect(listed).toEqual({
      id: busy.id,
      groupId: group,
      name: 'busy',
      platform: 'linux',
      arch: 'x64',
      labels: ['linux', 'x64'],
      version: '1.2.3',
      lastSeen: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      status: 'busy',
    });
    expect(listedRunners.find((runner) => runner['id'] === waiting.id)?.['lastSeen']).toBeNull();
    expect(dashboard.runners.slice(0, 3).every((runner) => runner.lastSeen === null)).toBe(true);
    expect(dashboard.jobs.map(({ id, title, state }) => ({ id, title, state }))).toEqual([
      { id: newer.id, title: 'Newer', state: 'running' },
      { id: older.id, title: 'Older', state: 'running' },
    ]);
    expect(Object.keys(dashboard.jobs[0]).sort()).toEqual([
      'attempt',
      'branch',
      'commit',
      'createdAt',
      'groupId',
      'id',
      'labels',
      'pullRequest',
      'repository',
      'state',
      'title',
    ]);
    expect(await stage.runners.dashboard(randomUUID())).toEqual({ groups: [], runners: [], jobs: [] });
  });
});
