import type { CloudLocale, RemoteTeamInviteRequest } from '@pi-kit/remote-protocol';

type InviteRole = RemoteTeamInviteRequest['role'];
type InviteState = 'pending' | 'accepted' | 'revoked';
export type StoredInvitation = { id: string; email: string; role: InviteRole; state: InviteState; expiresAt: Date };
export type InvitationSend = { invite: RemoteTeamInviteRequest; id: string } | { invitationId: string };
export type InvitationReservation = { id: string; email: string; role: InviteRole } | 'not-pending' | 'already-pending';
export type InvitationRedemption =
  'wrong-address' | 'revoked' | 'used' | 'expired' | 'already-accepted' | 'preview' | 'accept';

export class InvitationRules {
  static readonly LIST_LIMIT = 100;
  static readonly PER_MINUTE = 12;
  static readonly VALID_DAYS = 7;

  static rateLimited(sentLastMinute: number): boolean {
    return sentLastMinute >= InvitationRules.PER_MINUTE;
  }

  static locale(invited: CloudLocale | undefined, inviter: CloudLocale | undefined): CloudLocale | undefined {
    return invited ?? inviter;
  }

  static reservation(action: InvitationSend, previous: StoredInvitation | undefined, now: Date): InvitationReservation {
    if ('invitationId' in action) {
      if (previous?.state !== 'pending') return 'not-pending';
      return { id: previous.id, email: previous.email, role: previous.role };
    }
    if (previous?.state === 'pending' && previous.expiresAt > now) return 'already-pending';
    return { id: previous?.id ?? action.id, email: action.invite.email, role: action.invite.role };
  }

  static redemption(input: {
    invite: StoredInvitation & { acceptedSubject: string | null };
    accountEmail: string | undefined;
    recipient: { subject: string; verifiedEmail?: string };
    member: boolean;
    accept: boolean;
    now: Date;
  }): InvitationRedemption {
    const { invite, accountEmail, recipient, member, accept, now } = input;
    if (!accountEmail || accountEmail !== recipient.verifiedEmail || accountEmail !== invite.email)
      return 'wrong-address';
    if (invite.state === 'revoked') return 'revoked';
    if (invite.state === 'accepted')
      return invite.acceptedSubject === recipient.subject && member ? 'already-accepted' : 'used';
    if (invite.expiresAt <= now) return 'expired';
    return accept ? 'accept' : 'preview';
  }
}
