import { ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { TeamInvitationRegistry } from './team-invitation-registry.service';
import { TeamInvitationsRepository } from './team-invitations.repository';
import { TeamsFixture } from './teams.fixture';

describe.skipIf(!SchemaTestDatabase.url)('Team invitations repository', () => {
  let fixture: SchemaTestDatabase;
  let invitations: TeamInvitationRegistry;
  let team: string;

  const owner = () => ({ teamId: team, subject: 'owner-a' });
  const token = () => randomBytes(32).toString('hex');
  const invite = (email: string, role: 'viewer' | 'operator' = 'viewer') => ({
    invite: { email, role },
    id: randomUUID(),
  });
  const guest = { subject: 'guest-g', verifiedEmail: 'guest@example.test' };
  const audit = () =>
    fixture.seed`select actor, action, target from remote_team_audit where team_id=${team} order by id`;
  const stored = () =>
    fixture.seed`select id, email, role, token_digest as digest, inviter, state, delivery,
      accepted_subject as "acceptedSubject", round(extract(epoch from expires_at - now()) / 86400)::int as days
      from remote_team_invitation where team_id=${team} order by email`;
  const members = async () =>
    Object.fromEntries(
      (
        await fixture.seed<{ subject: string; role: string }[]>`
          select subject, role from remote_team_member where team_id=${team} order by subject`
      ).map(({ subject, role }) => [subject, role]),
    );

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    const relay = await fixture.relay();
    const kit = new TeamsFixture(relay);
    invitations = new TeamInvitationRegistry(
      new TeamInvitationsRepository(relay),
      kit.repository,
      kit.auditRepository,
      kit.access,
      kit.membership,
      kit.audit,
      kit.accounts,
      relay,
    );
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team, remote_cloud_account cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator' });
    await fixture.account('operator-b', 'operator@example.test');
    await fixture.account('guest-g', 'guest@example.test');
  });

  it('reserves an invitation for a week and audits it', async () => {
    const action = invite('guest@example.test', 'operator');
    const digest = token();
    expect(await invitations.reserve(owner(), action, digest)).toEqual({
      id: action.id,
      email: 'guest@example.test',
      role: 'operator',
      team: 'Team',
    });
    expect(await stored()).toEqual([
      {
        id: action.id,
        email: 'guest@example.test',
        role: 'operator',
        digest,
        inviter: 'owner-a',
        state: 'pending',
        delivery: 'sending',
        acceptedSubject: null,
        days: 7,
      },
    ]);
    expect(await audit()).toEqual([{ actor: 'owner-a', action: 'invite.created', target: action.id }]);
  });

  it('chooses the language of the invited account and otherwise of the inviter at the time of sending', async () => {
    await fixture.account('owner-a', 'owner@example.test');
    const action = invite('guest@example.test');
    expect((await invitations.reserve(owner(), action, token())).locale).toBeUndefined();
    await fixture.seed`update remote_cloud_account set locale='de' where subject='owner-a'`;
    expect((await invitations.reserve(owner(), { invitationId: action.id }, token())).locale).toBe('de');
    expect((await invitations.reserve(owner(), invite('stranger@example.test'), token())).locale).toBe('de');
    await fixture.seed`update remote_cloud_account set locale='en' where subject='guest-g'`;
    expect((await invitations.reserve(owner(), { invitationId: action.id }, token())).locale).toBe('en');
  });

  it('refuses a second invitation for a pending address and for a member', async () => {
    await invitations.reserve(owner(), invite('guest@example.test'), token());
    await expect(invitations.reserve(owner(), invite('guest@example.test'), token())).rejects.toThrow(
      new ConflictException('An invitation is already pending for this address. Resend it from the list.'),
    );
    await expect(invitations.reserve(owner(), invite('operator@example.test'), token())).rejects.toThrow(
      new ConflictException('This person is already a team member.'),
    );
    expect(await stored()).toHaveLength(1);
  });

  it('resends a pending invitation with a new token', async () => {
    const action = invite('guest@example.test');
    await invitations.reserve(owner(), action, token());
    await invitations.markDelivery(action.id, 'other-digest', 'failed');
    expect((await stored())[0].delivery).toBe('sending');
    const digest = token();
    expect(await invitations.reserve(owner(), { invitationId: action.id }, digest)).toEqual({
      id: action.id,
      email: 'guest@example.test',
      role: 'viewer',
      team: 'Team',
    });
    await invitations.markDelivery(action.id, digest, 'sent');
    expect((await stored())[0]).toMatchObject({ id: action.id, digest, delivery: 'sent', state: 'pending' });
    expect((await audit()).map(({ action: name }) => name)).toEqual(['invite.created', 'invite.resent']);
    await expect(invitations.reserve(owner(), { invitationId: randomUUID() }, token())).rejects.toThrow(
      new NotFoundException('This invitation is no longer pending.'),
    );
  });

  it('reuses the row of an expired, revoked or accepted invitation for a new one', async () => {
    const first = invite('guest@example.test');
    await invitations.reserve(owner(), first, token());
    await fixture.seed`update remote_team_invitation set expires_at = now() - interval '1 second'`;
    const second = invite('guest@example.test', 'operator');
    expect((await invitations.reserve(owner(), second, token())).id).toBe(first.id);
    await invitations.revoke(owner(), first.id);
    await expect(invitations.reserve(owner(), { invitationId: first.id }, token())).rejects.toThrow(
      new NotFoundException('This invitation is no longer pending.'),
    );
    await fixture.seed`update remote_team_invitation set state='accepted', accepted_subject='someone'`;
    const digest = token();
    expect((await invitations.reserve(owner(), invite('guest@example.test'), digest)).id).toBe(first.id);
    expect(await stored()).toMatchObject([
      { id: first.id, role: 'viewer', digest, state: 'pending', delivery: 'sending', acceptedSubject: null, days: 7 },
    ]);
  });

  it('allows twelve invitations a minute per team', async () => {
    for (let index = 0; index < 12; index++)
      await invitations.reserve(owner(), invite(`guest-${index}@example.test`), token());
    const blocked = invitations.reserve(owner(), invite('late@example.test'), token());
    await expect(blocked).rejects.toBeInstanceOf(HttpException);
    await expect(blocked).rejects.toMatchObject({
      status: 429,
      message: 'Wait a minute before sending more invitations.',
    });
    await fixture.seed`update remote_team_audit set recorded_at = now() - interval '61 seconds'
      where id = (select min(id) from remote_team_audit)`;
    await invitations.reserve(owner(), invite('late@example.test'), token());
    expect(await stored()).toHaveLength(13);
  });

  it('lets only the owner manage invitations', async () => {
    const action = invite('guest@example.test');
    await invitations.reserve(owner(), action, token());
    const operator = { teamId: team, subject: 'operator-b' };
    const stranger = { teamId: team, subject: 'stranger' };
    await expect(invitations.reserve(operator, invite('x@example.test'), token())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(invitations.reserve(stranger, invite('x@example.test'), token())).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      invitations.reserve({ teamId: randomUUID(), subject: 'owner-a' }, invite('x@example.test'), token()),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(invitations.revoke(operator, action.id)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(invitations.revoke(stranger, action.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await invitations.list(operator)).toEqual([]);
    expect(await invitations.list(stranger)).toEqual([]);
    const raced = await fixture.whileTeamLocked(
      team,
      () => invitations.revoke(owner(), action.id),
      (sql) => sql`update remote_team_member set role='operator' where team_id=${team} and subject='owner-a'`,
    );
    expect(raced).toMatchObject({ status: 'rejected', reason: expect.any(ForbiddenException) });
    expect((await stored())[0].state).toBe('pending');
  });

  it('revokes a pending invitation once', async () => {
    const action = invite('guest@example.test');
    await invitations.reserve(owner(), action, token());
    await invitations.revoke(owner(), action.id);
    await expect(invitations.revoke(owner(), action.id)).rejects.toThrow(
      new NotFoundException('This invitation is no longer pending.'),
    );
    await expect(invitations.revoke(owner(), randomUUID())).rejects.toBeInstanceOf(NotFoundException);
    expect((await stored())[0].state).toBe('revoked');
    expect((await audit()).map(({ action: name }) => name)).toEqual(['invite.created', 'invite.revoked']);
  });

  it('lists invitations for the owner, most recently changed first, and marks expired ones', async () => {
    const older = invite('older@example.test');
    const newer = invite('newer@example.test', 'operator');
    await invitations.reserve(owner(), older, token());
    await invitations.reserve(owner(), newer, token());
    await fixture.seed`update remote_team_invitation set updated_at = now() - interval '1 hour',
      expires_at = '2031-01-02T03:04:05.000Z' where id=${older.id}`;
    await fixture.seed`update remote_team_invitation set expires_at = now() where id=${newer.id}`;
    const listed = await invitations.list(owner());
    expect(listed).toMatchObject([
      { id: newer.id, email: 'newer@example.test', role: 'operator', state: 'expired', delivery: 'sending' },
      {
        id: older.id,
        email: 'older@example.test',
        role: 'viewer',
        state: 'pending',
        delivery: 'sending',
        expiresAt: '2031-01-02T03:04:05.000Z',
      },
    ]);
    expect(Object.keys(listed[0]).sort()).toEqual(['delivery', 'email', 'expiresAt', 'id', 'role', 'state']);
    await fixture.seed`insert into remote_team_invitation
      (id, team_id, email, role, token_digest, inviter, expires_at, state, delivery)
      select gen_random_uuid(), ${team}, 'bulk-' || n || '@example.test', 'viewer', 'digest-' || n, 'owner-a',
        now(), 'revoked', 'sent' from generate_series(1, 120) n`;
    expect(await invitations.list(owner())).toHaveLength(100);
  });

  it('previews an invitation without changing anything', async () => {
    const digest = token();
    await invitations.reserve(owner(), invite('guest@example.test', 'operator'), digest);
    expect(await invitations.redeem(digest, guest, false)).toEqual({
      teamId: team,
      team: 'Team',
      role: 'operator',
      state: 'pending',
    });
    expect(await members()).toEqual({ 'operator-b': 'operator', 'owner-a': 'owner' });
    expect((await stored())[0].state).toBe('pending');
  });

  it('accepts an invitation once for the invited account', async () => {
    const digest = token();
    const action = invite('guest@example.test', 'operator');
    await invitations.reserve(owner(), action, digest);
    expect(await invitations.redeem(digest, guest, true)).toEqual({
      teamId: team,
      team: 'Team',
      role: 'operator',
      state: 'accepted',
      joined: true,
    });
    expect(await members()).toEqual({ 'guest-g': 'operator', 'operator-b': 'operator', 'owner-a': 'owner' });
    expect((await stored())[0]).toMatchObject({ state: 'accepted', acceptedSubject: 'guest-g' });
    expect((await audit()).at(-1)).toEqual({ actor: 'guest-g', action: 'invite.accepted', target: action.id });
    expect(await invitations.redeem(digest, guest, true)).toEqual({
      teamId: team,
      team: 'Team',
      role: 'operator',
      state: 'accepted',
    });
    expect(await invitations.redeem(digest, guest, false)).toMatchObject({ state: 'accepted' });
    await fixture.seed`delete from remote_team_member where team_id=${team} and subject='guest-g'`;
    await expect(invitations.redeem(digest, guest, true)).rejects.toThrow(
      new NotFoundException('This invitation has already been used.'),
    );
    expect(await audit()).toHaveLength(2);
  });

  it('keeps the role of someone who already is a member', async () => {
    const digest = token();
    await invitations.reserve(owner(), invite('guest@example.test', 'operator'), digest);
    await fixture.member(team, 'guest-g', 'viewer');
    expect(await invitations.redeem(digest, guest, true)).toMatchObject({ state: 'accepted', joined: false });
    expect((await members())['guest-g']).toBe('viewer');
  });

  it('refuses an invitation that is unknown, revoked, expired or meant for another address', async () => {
    const digest = token();
    const action = invite('guest@example.test');
    await invitations.reserve(owner(), action, digest);
    await expect(invitations.redeem(token(), guest, true)).rejects.toThrow(
      new NotFoundException('This invitation is invalid or has been replaced.'),
    );
    const wrongAddress = new ForbiddenException(
      'Sign in with the verified email address that received this invitation.',
    );
    await expect(
      invitations.redeem(digest, { subject: 'operator-b', verifiedEmail: 'operator@example.test' }, true),
    ).rejects.toThrow(wrongAddress);
    await expect(invitations.redeem(digest, { subject: 'guest-g' }, true)).rejects.toThrow(wrongAddress);
    await expect(
      invitations.redeem(digest, { subject: 'nobody', verifiedEmail: 'guest@example.test' }, false),
    ).rejects.toThrow(wrongAddress);
    await fixture.seed`update remote_team_invitation set expires_at = now() where id=${action.id}`;
    await expect(invitations.redeem(digest, guest, false)).rejects.toThrow(
      new NotFoundException('This invitation expired. Ask the team owner to resend it.'),
    );
    await invitations.revoke(owner(), action.id);
    await expect(invitations.redeem(digest, guest, true)).rejects.toThrow(
      new NotFoundException('The team owner revoked this invitation.'),
    );
    expect(await members()).toEqual({ 'operator-b': 'operator', 'owner-a': 'owner' });
  });

  it('refuses an invitation at the membership limit', async () => {
    const digest = token();
    await invitations.reserve(owner(), invite('guest@example.test'), digest);
    for (let index = 0; index < 50; index++) await fixture.team(`Filler ${index}`, { 'guest-g': 'viewer' });
    await expect(invitations.redeem(digest, guest, true)).rejects.toThrow(
      new ConflictException('You have reached the team membership limit.'),
    );
    expect((await stored())[0].state).toBe('pending');
  });

  it('joins once when the same invitation is redeemed twice at the same time', async () => {
    const digest = token();
    await invitations.reserve(owner(), invite('guest@example.test'), digest);
    const outcomes = await Promise.all([
      invitations.redeem(digest, guest, true),
      invitations.redeem(digest, guest, true),
    ]);
    expect(outcomes.filter((outcome) => outcome.joined)).toHaveLength(1);
    expect(outcomes.every(({ state }) => state === 'accepted')).toBe(true);
    expect((await audit()).filter(({ action }) => action === 'invite.accepted')).toHaveLength(1);
    expect((await members())['guest-g']).toBe('viewer');
  });
});
