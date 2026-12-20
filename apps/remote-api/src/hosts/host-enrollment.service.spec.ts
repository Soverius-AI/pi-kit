import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudProblem } from '../app/cloud-problem';
import type { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import type { RemotePrincipalService } from '../identity/remote-principal.service';
import { TeamsFixture } from '../teams/teams.fixture';
import { HostEnrollmentController } from './host-enrollment.controller';
import { HostEnrollmentService } from './host-enrollment.service';

describe.skipIf(!SchemaTestDatabase.url)('Setup codes', () => {
  let fixture: SchemaTestDatabase;
  let relay: CloudDatabase;
  let kit: TeamsFixture;
  let enrollments: HostEnrollmentService;
  let team: string;

  const key = () => randomBytes(32).toString('base64url');
  const restarted = () => new HostEnrollmentService(kit.access, kit.hosts, kit.audit, relay);
  const hosts = () => fixture.seed`select id, name from remote_team_host where team_id=${team} order by name`;
  const audit = () =>
    fixture.seed`select actor, action, target from remote_team_audit where team_id=${team} order by id`;
  const refusal = async (attempt: Promise<unknown>) => {
    const problem = await attempt.then(
      () => undefined,
      (error: unknown) => error,
    );
    return problem instanceof ConflictException || problem instanceof NotFoundException
      ? CloudProblem.codeOf(problem)
      : problem;
  };

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    relay = await fixture.relay();
    kit = new TeamsFixture(relay);
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator' });
    enrollments = restarted();
  });

  afterEach(() => vi.restoreAllMocks());

  it('renews a code for the same computer and ends the code it replaces', async () => {
    const first = await enrollments.issue(team, 'owner-a', 'Laptop');
    const renewed = await enrollments.issue(team, 'owner-a', 'Laptop', first.id);
    expect(renewed.id).toBe(first.id);
    expect(renewed.code).not.toBe(first.code);
    await expect(enrollments.redeem(first.code, key())).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await hosts()).toEqual([]);
    expect(await enrollments.redeem(renewed.code, key())).toEqual({ id: first.id });
    expect(await hosts()).toEqual([{ id: first.id, name: 'Laptop' }]);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'host.setup-code.issued', target: first.id },
      { actor: 'owner-a', action: 'host.setup-code.renewed', target: first.id },
      { actor: 'owner-a', action: 'host.enrolled', target: first.id },
    ]);
  });

  it('renews a code that already expired under the same id', async () => {
    const first = await enrollments.issue(team, 'owner-a', 'Laptop');
    const later = Date.now() + 31 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await expect(enrollments.redeem(first.code, key())).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(enrollments.redeem(first.code, key())).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'host.setup-code.issued', target: first.id },
      { actor: 'owner-a', action: 'host.setup-code.expired', target: first.id },
    ]);
    const renewed = await enrollments.issue(team, 'owner-a', 'Laptop', first.id);
    expect(renewed).toMatchObject({ id: first.id, expiresAt: later + 30 * 60_000 });
    expect(await enrollments.redeem(renewed.code, key())).toEqual({ id: first.id });
  });

  it('does not count a renewal as another pending code of the team', async () => {
    const first = await enrollments.issue(team, 'owner-a', 'Laptop');
    for (let index = 1; index < 24; index++) await enrollments.issue(team, 'owner-a', `Laptop ${index}`);
    await expect(enrollments.issue(team, 'owner-a', 'One more')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect((await enrollments.issue(team, 'owner-a', 'Laptop', first.id)).id).toBe(first.id);
    await expect(enrollments.issue(team, 'owner-a', 'One more')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('refuses to renew the code of a connected computer, before and after a relay restart', async () => {
    const first = await enrollments.issue(team, 'owner-a', 'Laptop');
    const connectorKey = key();
    await enrollments.redeem(first.code, connectorKey);
    expect(await refusal(enrollments.issue(team, 'owner-a', 'Laptop', first.id))).toBe('host.setup-code-used');
    expect(await refusal(restarted().issue(team, 'owner-a', 'Laptop', first.id))).toBe('host.setup-code-used');
    expect(await enrollments.redeem(first.code, connectorKey)).toEqual({ id: first.id });
    expect(await hosts()).toEqual([{ id: first.id, name: 'Laptop' }]);
    expect(await audit()).toEqual([
      { actor: 'owner-a', action: 'host.setup-code.issued', target: first.id },
      { actor: 'owner-a', action: 'host.enrolled', target: first.id },
    ]);
  });

  it('refuses to renew a code it does not know or that belongs to another team', async () => {
    const other = await fixture.team('Other', { 'owner-a': 'owner' });
    const foreign = await enrollments.issue(other, 'owner-a', 'Server');
    expect(await refusal(enrollments.issue(team, 'owner-a', 'Laptop', randomUUID()))).toBe('host.setup-code-unknown');
    expect(await refusal(enrollments.issue(team, 'owner-a', 'Laptop', foreign.id))).toBe('host.setup-code-unknown');
    expect(await enrollments.redeem(foreign.code, key())).toEqual({ id: foreign.id });
    expect(await audit()).toEqual([]);
  });

  it('lets only the owner renew, checked under the team lock', async () => {
    const first = await enrollments.issue(team, 'owner-a', 'Laptop');
    await expect(enrollments.issue(team, 'operator-b', 'Laptop', first.id)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(enrollments.issue(team, 'stranger', 'Laptop', first.id)).rejects.toBeInstanceOf(NotFoundException);
    const raced = await fixture.whileTeamLocked(
      team,
      () => enrollments.issue(team, 'owner-a', 'Laptop', first.id),
      (sql) => sql`update remote_team_member set role='operator' where team_id=${team} and subject='owner-a'`,
    );
    expect(raced).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
    expect(await audit()).toEqual([{ actor: 'owner-a', action: 'host.setup-code.issued', target: first.id }]);
    await fixture.seed`update remote_team_member set role='owner' where team_id=${team} and subject='owner-a'`;
    expect(await enrollments.redeem(first.code, key())).toEqual({ id: first.id });
  });

  it('accepts the computer to renew on the route and refuses anything but an identifier', async () => {
    const api = new HostEnrollmentController(
      { account: () => ({ subject: 'owner-a' }) } as unknown as RemotePrincipalService,
      enrollments,
    );
    const auth = { cookies: 'session', origin: 'https://cloud.example.test' };
    const first = await api.issue(team, auth, { name: 'Laptop', mode: 'headless' });
    expect(await audit()).toEqual([{ actor: 'owner-a', action: 'host.setup-code.issued.headless', target: first.id }]);
    expect(() => api.issue(team, auth, { name: 'Laptop', mode: 'other' })).toThrow(BadRequestException);
    expect(await api.issue(team, auth, { name: 'Desk', renew: first.id })).toMatchObject({ id: first.id });
    expect(() => api.issue(team, auth, { name: 'Laptop', renew: 'first' })).toThrow(BadRequestException);
    expect(() => api.issue(team, auth, { name: 'Laptop', other: true })).toThrow(BadRequestException);
  });
});
