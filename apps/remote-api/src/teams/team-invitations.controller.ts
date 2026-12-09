import { RequestInput } from '../app/request-input';
import { CloudAuthorization, type CloudCredentials } from '../identity/cloud-credentials';
import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post } from '@nestjs/common';
import {
  RemoteTeamIdSchema,
  RemoteTeamInviteRequestSchema,
  RemoteTeamInviteTokenSchema,
} from '@pi-kit/remote-protocol';
import type { z } from 'zod';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { TeamInvitationsService } from './team-invitations.service';

@Controller('api/remote/cloud')
export class TeamInvitationsController {
  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(TeamInvitationsService) private readonly invitations: TeamInvitationsService,
  ) {}

  @Get('teams/:team/invitations')
  @Header('Cache-Control', 'no-store')
  list(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials) {
    const { subject } = this.principal.account(auth);
    return this.invitations.list(this.parse(RemoteTeamIdSchema, team), subject);
  }

  @Post('teams/:team/invitations')
  @HttpCode(204)
  create(@Param('team') team: string, @CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const { subject } = this.principal.account(auth, true);
    const origin = this.principal.requirePublicOrigin();
    return this.invitations.send(this.parse(RemoteTeamIdSchema, team), subject, origin, {
      invite: this.parse(RemoteTeamInviteRequestSchema, body),
    });
  }

  @Post('teams/:team/invitations/:id/resend')
  @HttpCode(204)
  resend(@Param('team') team: string, @Param('id') id: string, @CloudAuthorization() auth: CloudCredentials) {
    const { subject } = this.principal.account(auth, true);
    const origin = this.principal.requirePublicOrigin();
    return this.invitations.send(this.parse(RemoteTeamIdSchema, team), subject, origin, {
      invitationId: this.parse(RemoteTeamIdSchema, id),
    });
  }

  @Delete('teams/:team/invitations/:id')
  @HttpCode(204)
  revoke(@Param('team') team: string, @Param('id') id: string, @CloudAuthorization() auth: CloudCredentials) {
    const { subject } = this.principal.account(auth, true);
    return this.invitations.revoke(this.parse(RemoteTeamIdSchema, team), subject, this.parse(RemoteTeamIdSchema, id));
  }

  @Post('invitations/preview')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  preview(@CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const recipient = this.principal.invitationRecipient(auth);
    return this.invitations.redeem(this.parse(RemoteTeamInviteTokenSchema, body).token, recipient, false);
  }

  @Post('invitations/accept')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  accept(@CloudAuthorization() auth: CloudCredentials, @Body() body: unknown) {
    const recipient = this.principal.invitationRecipient(auth);
    return this.invitations.redeem(this.parse(RemoteTeamInviteTokenSchema, body).token, recipient, true);
  }

  private parse<T>(schema: z.ZodType<T>, value: unknown): T {
    return RequestInput.parse(schema, value, 'invitation.input-invalid', 'Check the invitation details and try again.');
  }
}
