import { Inject, Injectable, Logger } from '@nestjs/common';
import { Mailer, MailTransport } from '@nestjs/mail';
import type { RemoteTeamInviteRequest } from '@pi-kit/remote-protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import type { CloudMailTransport } from '../mail/cloud-mail.transport';
import { TeamAccess } from './team-access.service';
import { TeamInvitationEmail } from './team-invitation-email';
import { TeamInvitationRegistry } from './team-invitation-registry.service';
import { TeamMembersService } from './team-members.service';

@Injectable()
export class TeamInvitationsService {
  private readonly logger = new Logger(TeamInvitationsService.name);

  constructor(
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamInvitationRegistry) private readonly invitations: TeamInvitationRegistry,
    @Inject(TeamMembersService) private readonly members: TeamMembersService,
    @Inject(Mailer) private readonly mailer: Mailer,
    @Inject(MailTransport) private readonly transport: CloudMailTransport,
  ) {}

  async list(teamId: string, subject: string) {
    await this.access.requireOwnership(teamId, subject);
    return { available: !!this.transport.from, invitations: await this.invitations.list({ teamId, subject }) };
  }

  async send(
    teamId: string,
    subject: string,
    origin: string,
    request: { invite: RemoteTeamInviteRequest } | { invitationId: string },
  ): Promise<void> {
    await this.access.requireOwnership(teamId, subject);
    const from = this.transport.from;
    if (!from)
      throw CloudProblem.unavailable(
        'invitation.email-unavailable',
        'Team invitations require Cloud email. Ask your administrator to configure it.',
      );
    const token = randomBytes(32).toString('base64url');
    const key = Digest.sha256(token);
    const action = 'invite' in request ? { ...request, id: randomUUID() } : request;
    const { id, email, role, team, locale } = await this.invitations.reserve({ teamId, subject }, action, key);
    const url = new URL('/', origin);
    url.hash = `invite=${token}`;
    try {
      await this.mailer.send(TeamInvitationEmail, {
        from: { name: 'pi-kit Cloud', address: from },
        to: email,
        data: { team, role, url: url.href, locale },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      this.logger.warn(`Invitation ${id} could not be mailed (${error instanceof Error ? error.name : 'unknown'}).`);
      await this.invitations.markDelivery(id, key, 'failed');
      throw CloudProblem.unavailable(
        'invitation.delivery-failed',
        'The email could not be sent. Resend this invitation from Members.',
      );
    }
    await this.invitations.markDelivery(id, key, 'sent');
  }

  revoke(teamId: string, subject: string, id: string): Promise<void> {
    return this.invitations.revoke({ teamId, subject }, id);
  }

  async redeem(token: string, recipient: { subject: string; verifiedEmail?: string }, accept: boolean) {
    const { joined, ...invitation } = await this.invitations.redeem(Digest.sha256(token), recipient, accept);
    if (joined) this.members.changed(invitation.teamId, recipient.subject);
    return invitation;
  }
}
