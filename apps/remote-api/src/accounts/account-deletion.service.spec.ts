import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { ACCOUNT_DELETION_SIGN_IN_WINDOW_MS, DELETED_ACCOUNT_SUBJECT } from '@pi-kit/remote-protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import { CloudProblem } from '../app/cloud-problem';
import type { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import type { HostConnectionsService } from '../hosts/host-connections.service';
import { RemoteAccessService } from '../identity/access.service';
import { AccountDeletionsRepository } from '../identity/account-deletions.repository';
import { AccountRemovals } from '../identity/account-removals.service';
import { BrowserCookies } from '../identity/browser-session';
import type { KeycloakAccounts } from '../identity/keycloak-accounts';
import type { RemoteOidcService } from '../identity/oidc.service';
import { PostgresBrowserSessionStore } from '../identity/postgres-browser-session.store';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { SessionRecordsService } from '../identity/session-records.service';
import { TeamMembersService } from '../teams/team-members.service';
import { TeamsFixture } from '../teams/teams.fixture';
import { TeamsService } from '../teams/teams.service';
import { AccountDeletionController } from './account-deletion.controller';
import { AccountDeletionService } from './account-deletion.service';

describe.skipIf(!SchemaTestDatabase.url)('Account deletion', () => {
  const ORIGIN = 'https://cloud.example.test';
  const ada = { subject: 'ada', personal: false, canAccessTeams: true, canCreateTeam: true };
  const principalOf = (subject: string) => ({ ...ada, subject, verifiedEmail: `${subject}@example.test` });
  let fixture: SchemaTestDatabase;
  let relay: CloudDatabase;
  let kit: TeamsFixture;
  let access: RemoteAccessService;
  let removals: AccountRemovals;
  let deletion: AccountDeletionService;
  let api: AccountDeletionController;
  let own: string;
  let shared: string;
  let ownHost: string;

  const provider = { configured: true, deletes: vi.fn(async () => true), delete: vi.fn(async () => true) };
  const disconnect = vi.fn();
  const changed = vi.fn();
  const browser = async (subject = 'ada', signedIn: 'now' | 'unknown' | number = 'now') => {
    const signedInAt = signedIn === 'now' ? Date.now() : signedIn === 'unknown' ? undefined : signedIn;
    const session = await access.issueBrowserSession(principalOf(subject), undefined, signedInAt);
    return { cookies: `${BrowserCookies.SESSION}=${session?.token}`, origin: ORIGIN };
  };
  const mobile = async (subject = 'ada') => {
    const session = await access.issueMobileSession(principalOf(subject), Date.now());
    return { authorization: `Bearer ${session?.token}` };
  };
  const confirmation = () => ({ email: 'ada@example.test', teams: [own] });
  const code = async (attempt: Promise<unknown>) => {
    const problem = await attempt.then(
      () => undefined,
      (error: unknown) => error,
    );
    return problem instanceof HttpException ? CloudProblem.codeOf(problem) : problem;
  };
  const count = async (table: string, subject = 'ada') => {
    const columns: Record<string, string> = {
      remote_cloud_account: 'subject',
      remote_team_member: 'subject',
      remote_browser_session: 'subject',
      remote_notification_device: 'subject',
      remote_account_deletion: 'subject',
    };
    const [{ rows }] = await fixture.seed<{ rows: number }[]>`
      select count(*)::int as rows from ${fixture.seed(table)} where ${fixture.seed(columns[table])}=${subject}`;
    return rows;
  };
  const audit = (team: string) =>
    fixture.seed`select actor, action, target from remote_team_audit where team_id=${team} order by id`;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    relay = await fixture.relay();
    kit = new TeamsFixture(relay);
    const members = new TeamMembersService();
    members.subscribe(changed);
    access = new RemoteAccessService(
      new PostgresBrowserSessionStore(relay, new SessionRecordsService()),
      new CloudConfig({}),
    );
    removals = new AccountRemovals(
      new AccountDeletionsRepository(relay),
      provider as unknown as KeycloakAccounts,
      relay,
    );
    deletion = new AccountDeletionService(
      new RemotePrincipalService(access, { publicOrigin: ORIGIN } as RemoteOidcService, relay),
      access,
      kit.accounts,
      removals,
      new TeamsService(
        kit.repository,
        kit.hostRepository,
        kit.policyRepository,
        kit.auditRepository,
        kit.access,
        kit.membership,
        kit.policies,
        members,
      ),
      members,
      { disconnect } as unknown as HostConnectionsService,
    );
    api = new AccountDeletionController(deletion);
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    provider.deletes.mockResolvedValue(true);
    provider.delete.mockResolvedValue(true);
    await fixture.seed`truncate remote_team, remote_cloud_account, remote_browser_session, remote_team_deletion,
      remote_account_deletion cascade`;
    for (const subject of ['ada', 'bob']) await fixture.account(subject, `${subject}@example.test`, subject);
    own = await fixture.team('Own', { ada: 'owner', bob: 'operator' });
    shared = await fixture.team('Shared', { bob: 'owner', ada: 'operator' });
    ownHost = (await fixture.host(own, 'Laptop')).id;
    await fixture.host(shared, 'Server');
    await kit.audit.record(shared, 'ada', 'thread.prompt.requested', 'host/thread/1');
    await kit.audit.record(shared, 'bob', 'member.saved', 'ada');
    await kit.audit.record(shared, 'bob', 'host.enrolled', 'server');
    const group = randomUUID();
    await fixture.seed`insert into remote_runner_group (id, team_id, name, mode, repositories, concurrency)
      values (${group}, ${shared}, 'Machines', 'machine', '{}', 1)`;
    await fixture.seed`insert into remote_runner_job (id, group_id, requester, request_id, spec, approved_by)
      values (${randomUUID()}, ${group}, 'ada', ${randomUUID()}, '{}', 'ada'),
        (${randomUUID()}, ${group}, 'bob', ${randomUUID()}, '{}', null)`;
    await fixture.seed`insert into remote_usage_operation
      (id, team_id, source, actor, executor, project, dispatched_at, host_id, thread_id, operation_id)
      values (${randomUUID()}, ${shared}, 'interactive', 'ada', 'host:Server', 'app', now(), ${randomUUID()}, 't',
        ${randomUUID()}),
        (${randomUUID()}, ${shared}, 'interactive', 'bob', 'host:Server', 'app', now(), ${randomUUID()}, 't',
        ${randomUUID()})`;
    const invitation = (team: string, email: string, inviter: string, state = 'pending') =>
      fixture.seed`insert into remote_team_invitation
        (id, team_id, email, role, token_digest, inviter, expires_at, state, delivery, accepted_subject)
        values (${randomUUID()}, ${team}, ${email}, 'viewer', ${randomBytes(32).toString('hex')}, ${inviter},
          now() + interval '7 days', ${state}, 'sent', ${state === 'accepted' ? 'ada' : null})`;
    const third = await fixture.team('Third', { bob: 'owner' });
    await invitation(shared, 'carol@example.test', 'ada');
    await invitation(shared, 'ada@example.test', 'bob', 'accepted');
    await invitation(third, 'ada@example.test', 'bob');
    await invitation(third, 'dave@example.test', 'bob');
  });

  it('shows what goes with the account before anything is deleted', async () => {
    expect(await deletion.preview(await browser())).toEqual({
      email: 'ada@example.test',
      teams: [{ id: own, name: 'Own', otherMembers: 1, computers: 1 }],
      memberships: 1,
      identity: 'deleted',
      signIn: 'recent',
    });
    provider.deletes.mockResolvedValue(false);
    const stale = Date.now() - ACCOUNT_DELETION_SIGN_IN_WINDOW_MS - 1000;
    expect(await deletion.preview(await browser('ada', stale))).toMatchObject({ identity: 'kept', signIn: 'required' });
    expect(await deletion.preview(await browser('ada', 'unknown'))).toMatchObject({ signIn: 'required' });
    expect(await deletion.preview(await browser('bob'))).toMatchObject({
      email: 'bob@example.test',
      teams: [
        { id: shared, name: 'Shared', otherMembers: 1, computers: 1 },
        { id: expect.any(String), name: 'Third', otherMembers: 0, computers: 0 },
      ],
      memberships: 1,
    });
    await expect(deletion.preview({})).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await count('remote_cloud_account')).toBe(1);
  });

  it('refuses a session that is not fresh, a wrong address, a stale team list and a foreign origin', async () => {
    const stale = await browser('ada', Date.now() - ACCOUNT_DELETION_SIGN_IN_WINDOW_MS - 1000);
    const fresh = await browser();
    expect(await code(deletion.delete(stale, confirmation()))).toBe('identity.recent-sign-in-required');
    expect(await code(deletion.delete(await browser('ada', 'unknown'), confirmation()))).toBe(
      'identity.recent-sign-in-required',
    );
    expect(await code(deletion.delete(fresh, { email: 'bob@example.test', teams: [own] }))).toBe(
      'identity.deletion-confirmation-invalid',
    );
    for (const teams of [[], [shared], [own, shared]])
      expect(await code(deletion.delete(fresh, { email: 'ada@example.test', teams }))).toBe(
        'identity.deletion-changed',
      );
    await expect(
      deletion.delete({ ...fresh, origin: 'https://evil.example.test' }, confirmation()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(() => api.delete(fresh, { email: 'ada@example.test' })).toThrow(BadRequestException);
    expect(() => api.delete(fresh, { ...confirmation(), keep: true })).toThrow(BadRequestException);
    expect(await count('remote_cloud_account')).toBe(1);
    expect(await count('remote_team_member')).toBe(2);
    expect(await count('remote_account_deletion')).toBe(0);
    expect(provider.delete).not.toHaveBeenCalled();
    expect(await deletion.preview(fresh)).toMatchObject({ email: 'ada@example.test' });
  });

  it('deletes the account with the teams it owns and keeps other teams complete without the person', async () => {
    const auth = await browser();
    const phone = await mobile();
    const bob = await browser('bob');
    await fixture.seed`insert into remote_notification_device
      (id, subject, email, session_digest, platform, sealed_token, expires_at)
      values ('device-a', 'ada', 'ada@example.test', 'digest', 'ios', 'sealed', now() + interval '1 day')`;
    const live = access.session(undefined, auth.cookies.split('=')[1]);
    expect(await api.delete(auth, { email: ' Ada@Example.test ', teams: [own] })).toEqual({ identity: 'deleted' });

    expect(provider.delete.mock.calls).toEqual([['ada']]);
    for (const table of [
      'remote_cloud_account',
      'remote_team_member',
      'remote_browser_session',
      'remote_notification_device',
      'remote_account_deletion',
    ])
      expect(await count(table)).toBe(0);
    expect(await fixture.seed`select name from remote_team order by name`).toEqual([
      { name: 'Shared' },
      { name: 'Third' },
    ]);
    expect(await fixture.seed`select actor from remote_team_deletion where team_id=${own}`).toEqual([
      { actor: DELETED_ACCOUNT_SUBJECT },
    ]);
    expect(await audit(shared)).toEqual([
      { actor: DELETED_ACCOUNT_SUBJECT, action: 'thread.prompt.requested', target: 'host/thread/1' },
      { actor: 'bob', action: 'member.saved', target: DELETED_ACCOUNT_SUBJECT },
      { actor: 'bob', action: 'host.enrolled', target: 'server' },
      { actor: DELETED_ACCOUNT_SUBJECT, action: 'member.account-deleted', target: DELETED_ACCOUNT_SUBJECT },
    ]);
    expect(await fixture.seed`select requester, approved_by from remote_runner_job order by requester`).toEqual([
      { requester: 'bob', approved_by: null },
      { requester: DELETED_ACCOUNT_SUBJECT, approved_by: DELETED_ACCOUNT_SUBJECT },
    ]);
    expect(await fixture.seed`select actor from remote_usage_operation order by actor`).toEqual([
      { actor: 'bob' },
      { actor: DELETED_ACCOUNT_SUBJECT },
    ]);
    expect(await fixture.seed`select email, inviter, state from remote_team_invitation order by email`).toEqual([
      { email: 'carol@example.test', inviter: DELETED_ACCOUNT_SUBJECT, state: 'pending' },
      { email: 'dave@example.test', inviter: 'bob', state: 'pending' },
    ]);
    expect(await fixture.seed`select subject, role from remote_team_member where team_id=${shared}`).toEqual([
      { subject: 'bob', role: 'owner' },
    ]);

    expect(live?.revoked.signal.aborted).toBe(true);
    await expect(deletion.preview(auth)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(deletion.preview(phone)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(deletion.delete(auth, confirmation())).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await access.issueBrowserSession(principalOf('ada'))).toBeUndefined();
    expect(disconnect.mock.calls).toEqual([[ownHost]]);
    expect(changed.mock.calls).toEqual([
      [own, undefined],
      [shared, 'ada'],
    ]);
    expect(await deletion.preview(bob)).toMatchObject({ email: 'bob@example.test', memberships: 0 });

    expect(await kit.accounts.bind('ada-again', 'ada@example.test', 'Ada')).toBe(true);
    const again = await access.issueBrowserSession(
      { ...principalOf('ada'), subject: 'ada-again' },
      undefined,
      Date.now(),
    );
    expect(
      await deletion.preview({ cookies: `${BrowserCookies.SESSION}=${again?.token}`, origin: ORIGIN }),
    ).toMatchObject({ teams: [], memberships: 0 });
  });

  it('deletes from a mobile session and keeps the sign-in account where the relay cannot delete it', async () => {
    provider.deletes.mockResolvedValue(false);
    expect(await deletion.delete(await mobile(), confirmation())).toEqual({ identity: 'kept' });
    expect(provider.delete).not.toHaveBeenCalled();
    expect(await count('remote_cloud_account')).toBe(0);
    expect(await count('remote_account_deletion')).toBe(0);
    expect(await kit.accounts.bind('ada', 'ada@example.test', 'Ada')).toBe(true);
    expect(await deletion.preview(await browser())).toMatchObject({ teams: [], memberships: 0 });
  });

  it('finishes a deletion whose sign-in account could not be removed at once', async () => {
    const deletions = new AccountDeletionsRepository(relay);
    provider.delete.mockResolvedValue(false);
    expect(await deletion.delete(await browser(), confirmation())).toEqual({ identity: 'pending' });
    expect(await count('remote_cloud_account')).toBe(0);
    expect(await deletions.awaited('ada')).toBe(true);
    expect(await deletions.awaited('bob')).toBe(false);
    await removals.sweep();
    expect(await deletions.awaited('ada')).toBe(true);
    provider.delete.mockResolvedValue(true);
    await removals.sweep();
    expect(await deletions.awaited('ada')).toBe(false);
    expect(provider.delete.mock.calls).toEqual([['ada'], ['ada'], ['ada']]);
  });

  it('deletes nothing when ownership changes while the request waits for the team', async () => {
    const auth = await browser();
    const raced = await fixture.whileTeamLocked(
      shared,
      () => deletion.delete(auth, confirmation()),
      async (tx) => {
        await tx`update remote_team_member set role='operator' where team_id=${shared} and subject='bob'`;
        await tx`update remote_team_member set role='owner' where team_id=${shared} and subject='ada'`;
      },
    );
    expect(raced).toMatchObject({ status: 'rejected', reason: expect.any(ConflictException) });
    expect(await count('remote_cloud_account')).toBe(1);
    expect(await fixture.seed`select count(*)::int as teams from remote_team`).toEqual([{ teams: 3 }]);
    expect(await deletion.delete(auth, { email: 'ada@example.test', teams: [own, shared] })).toEqual({
      identity: 'deleted',
    });
    expect(await fixture.seed`select name from remote_team`).toEqual([{ name: 'Third' }]);
  });
});
