import { Inject, Injectable } from '@nestjs/common';
import type { RemoteTeamInvite, RemoteTeamInvitePreview } from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { CloudDatabase } from '../database/cloud-database';
import { CloudAccountsService } from '../identity/cloud-accounts.service';
import { TeamAccess } from './team-access.service';
import { TeamAuditRepository } from './team-audit.repository';
import { TeamAudit } from './team-audit.service';
import { InvitationRules, type InvitationSend } from './team-invitation-rules';
import { TeamInvitationsRepository } from './team-invitations.repository';
import { TeamMembership } from './team-membership.service';
import { TeamRepository } from './team.repository';

type TeamActor = { teamId: string; subject: string };
type Recipient = { subject: string; verifiedEmail?: string };

@Injectable()
export class TeamInvitationRegistry {
  private static readonly SENT = ['invite.created', 'invite.resent'];

  constructor(
    @Inject(TeamInvitationsRepository) private readonly invitations: TeamInvitationsRepository,
    @Inject(TeamRepository) private readonly teams: TeamRepository,
    @Inject(TeamAuditRepository) private readonly history: TeamAuditRepository,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamMembership) private readonly membership: TeamMembership,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(CloudAccountsService) private readonly accounts: CloudAccountsService,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  list({ teamId, subject }: TeamActor): Promise<RemoteTeamInvite[]> {
    return this.invitations.list(teamId, subject);
  }

  async reserve({ teamId, subject }: TeamActor, action: InvitationSend, digest: string) {
    return this.database.transaction(async (tx) => {
      const { name: team } = await this.access.requireOwner(tx, teamId, subject);
      const sent = await this.history.recentCount(tx, teamId, TeamInvitationRegistry.SENT, 60);
      if (InvitationRules.rateLimited(sent))
        throw CloudProblem.tooManyRequests('invitation.rate-limited', 'Wait a minute before sending more invitations.');
      const previous = await this.invitations.previous(
        tx,
        teamId,
        'invite' in action ? { email: action.invite.email } : { id: action.invitationId },
      );
      const reservation = InvitationRules.reservation(action, previous, new Date());
      if (reservation === 'not-pending') throw this.notPending();
      if (reservation === 'already-pending')
        throw CloudProblem.conflict(
          'invitation.already-pending',
          'An invitation is already pending for this address. Resend it from the list.',
        );
      const { email, role } = reservation;
      const invited = await this.accounts.subjectForEmail(email, tx);
      if (invited && (await this.teams.isMember(tx, teamId, invited)))
        throw CloudProblem.conflict('invitation.already-member', 'This person is already a team member.');
      const id = await this.invitations.save(tx, {
        id: reservation.id,
        teamId,
        email,
        role,
        tokenDigest: digest,
        inviter: subject,
      });
      await this.audit.record(teamId, subject, 'invite' in action ? 'invite.created' : 'invite.resent', id, tx);
      const locales = await this.accounts.locales(invited ? [invited, subject] : [subject], tx);
      const locale = InvitationRules.locale(invited ? locales.get(invited) : undefined, locales.get(subject));
      return { id, email, role, team, locale };
    });
  }

  markDelivery(id: string, digest: string, delivery: RemoteTeamInvite['delivery']): Promise<void> {
    return this.invitations.markDelivery(id, digest, delivery);
  }

  async revoke({ teamId, subject }: TeamActor, id: string): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, subject);
      if (!(await this.invitations.revokePending(tx, teamId, id))) throw this.notPending();
      await this.audit.record(teamId, subject, 'invite.revoked', id, tx);
    });
  }

  async redeem(
    digest: string,
    recipient: Recipient,
    accept: boolean,
  ): Promise<RemoteTeamInvitePreview & { joined?: boolean }> {
    return this.database.transaction(async (tx) => {
      const target = await this.invitations.teamOf(tx, digest);
      if (!target) throw this.invalid();
      if (accept && !(await this.membership.lockForJoin(tx, target, recipient.subject)))
        throw CloudProblem.notFound('invitation.team-unavailable', 'This team is unavailable.');
      const accountEmail = await this.accounts.lockEmail(tx, recipient.subject, 'share');
      const invite = await this.invitations.byToken(tx, digest);
      if (!invite) throw this.invalid();
      const { teamId, team, role } = invite;
      const member = await this.teams.isMember(tx, teamId, recipient.subject);
      switch (InvitationRules.redemption({ invite, accountEmail, recipient, member, accept, now: new Date() })) {
        case 'wrong-address':
          throw CloudProblem.forbidden(
            'invitation.wrong-address',
            'Sign in with the verified email address that received this invitation.',
          );
        case 'revoked':
          throw CloudProblem.notFound('invitation.revoked', 'The team owner revoked this invitation.');
        case 'used':
          throw CloudProblem.notFound('invitation.used', 'This invitation has already been used.');
        case 'expired':
          throw CloudProblem.notFound(
            'invitation.expired',
            'This invitation expired. Ask the team owner to resend it.',
          );
        case 'already-accepted':
          return { teamId, team, role, state: 'accepted' };
        case 'preview':
          return { teamId, team, role, state: 'pending' };
        case 'accept':
          if (!member && !(await this.membership.join(tx, teamId, recipient.subject, role)))
            throw CloudProblem.conflict('invitation.membership-limit', 'You have reached the team membership limit.');
          await this.invitations.accept(tx, invite.id, recipient.subject);
          await this.audit.record(teamId, recipient.subject, 'invite.accepted', invite.id, tx);
          return { teamId, team, role, state: 'accepted', joined: !member };
      }
    });
  }

  private notPending() {
    return CloudProblem.notFound('invitation.not-pending', 'This invitation is no longer pending.');
  }

  private invalid() {
    return CloudProblem.notFound('invitation.invalid', 'This invitation is invalid or has been replaced.');
  }
}
