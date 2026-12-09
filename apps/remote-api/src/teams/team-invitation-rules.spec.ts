import { describe, expect, it } from 'vitest';
import { InvitationRules, type StoredInvitation } from './team-invitation-rules';

const now = new Date('2031-01-02T03:04:05.000Z');
const later = new Date(now.getTime() + 60_000);
const earlier = new Date(now.getTime() - 60_000);
const stored = (change: Partial<StoredInvitation> = {}): StoredInvitation => ({
  id: 'stored',
  email: 'guest@example.test',
  role: 'viewer',
  state: 'pending',
  expiresAt: later,
  ...change,
});
const invite = { invite: { email: 'guest@example.test', role: 'operator' as const }, id: 'fresh' };

describe('InvitationRules.reservation', () => {
  it('creates an invitation and reuses the row of an expired, revoked or accepted one', () => {
    expect(InvitationRules.reservation(invite, undefined, now)).toEqual({
      id: 'fresh',
      email: 'guest@example.test',
      role: 'operator',
    });
    for (const previous of [
      stored({ expiresAt: earlier }),
      stored({ state: 'revoked' }),
      stored({ state: 'accepted' }),
    ])
      expect(InvitationRules.reservation(invite, previous, now)).toMatchObject({ id: 'stored', role: 'operator' });
  });

  it('refuses a second invitation while one is pending and unexpired', () => {
    expect(InvitationRules.reservation(invite, stored(), now)).toBe('already-pending');
    expect(InvitationRules.reservation(invite, stored({ expiresAt: now }), now)).toMatchObject({ id: 'stored' });
  });

  it('resends only a pending invitation, with its stored address and role', () => {
    const resend = { invitationId: 'stored' };
    expect(InvitationRules.reservation(resend, stored(), now)).toEqual({
      id: 'stored',
      email: 'guest@example.test',
      role: 'viewer',
    });
    expect(InvitationRules.reservation(resend, stored({ expiresAt: earlier }), now)).toMatchObject({ id: 'stored' });
    expect(InvitationRules.reservation(resend, stored({ state: 'revoked' }), now)).toBe('not-pending');
    expect(InvitationRules.reservation(resend, stored({ state: 'accepted' }), now)).toBe('not-pending');
    expect(InvitationRules.reservation(resend, undefined, now)).toBe('not-pending');
  });

  it('allows twelve invitations a minute', () => {
    expect(InvitationRules.rateLimited(11)).toBe(false);
    expect(InvitationRules.rateLimited(12)).toBe(true);
  });
});

describe('InvitationRules.redemption', () => {
  const guest = { subject: 'guest-g', verifiedEmail: 'guest@example.test' };
  const redeem = (change: Partial<Parameters<typeof InvitationRules.redemption>[0]> = {}) =>
    InvitationRules.redemption({
      invite: { ...stored(), acceptedSubject: null },
      accountEmail: 'guest@example.test',
      recipient: guest,
      member: false,
      accept: true,
      now,
      ...change,
    });

  it('previews or accepts a pending invitation for the invited account', () => {
    expect(redeem()).toBe('accept');
    expect(redeem({ accept: false })).toBe('preview');
  });

  it('requires the account, the session and the invitation to share one verified address', () => {
    expect(redeem({ accountEmail: undefined })).toBe('wrong-address');
    expect(redeem({ accountEmail: 'other@example.test' })).toBe('wrong-address');
    expect(redeem({ recipient: { subject: 'guest-g' } })).toBe('wrong-address');
    expect(redeem({ invite: { ...stored({ email: 'else@example.test' }), acceptedSubject: null } })).toBe(
      'wrong-address',
    );
  });

  it('checks the address before it reveals that an invitation was revoked, used or expired', () => {
    const revoked = { ...stored({ state: 'revoked' }), acceptedSubject: null };
    expect(redeem({ invite: revoked })).toBe('revoked');
    expect(redeem({ invite: revoked, accountEmail: 'other@example.test' })).toBe('wrong-address');
    expect(redeem({ invite: { ...stored({ expiresAt: now }), acceptedSubject: null } })).toBe('expired');
  });

  it('repeats an acceptance only for the same person while they are still a member', () => {
    const accepted = { ...stored({ state: 'accepted', expiresAt: earlier }), acceptedSubject: 'guest-g' };
    expect(redeem({ invite: accepted, member: true })).toBe('already-accepted');
    expect(redeem({ invite: accepted, member: false })).toBe('used');
    expect(redeem({ invite: { ...accepted, acceptedSubject: 'someone-else' }, member: true })).toBe('used');
  });
});

describe('InvitationRules.locale', () => {
  it('writes to an invited account in its own language', () => {
    expect(InvitationRules.locale('de', 'en')).toBe('de');
    expect(InvitationRules.locale('en', 'de')).toBe('en');
  });

  it('uses the language of the inviter for an address without an account language', () => {
    expect(InvitationRules.locale(undefined, 'de')).toBe('de');
  });

  it('leaves the language open when neither person chose one', () => {
    expect(InvitationRules.locale(undefined, undefined)).toBeUndefined();
  });
});
