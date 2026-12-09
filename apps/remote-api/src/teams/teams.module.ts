import { Module } from '@nestjs/common';
import { CloudConfigModule } from '../app/cloud-config.module';
import { DatabaseModule } from '../database/database.module';
import { IdentityModule } from '../identity/identity.module';
import { CloudMailModule } from '../mail/cloud-mail.module';
import { TeamAccess } from './team-access.service';
import { TeamAdminController } from './team-admin.controller';
import { TeamAuditRepository } from './team-audit.repository';
import { TeamAudit } from './team-audit.service';
import { TeamHostRepository } from './team-host.repository';
import { TeamHosts } from './team-hosts.service';
import { TeamInvitationRegistry } from './team-invitation-registry.service';
import { TeamInvitationsController } from './team-invitations.controller';
import { TeamInvitationsRepository } from './team-invitations.repository';
import { TeamInvitationsService } from './team-invitations.service';
import { TeamMembersService } from './team-members.service';
import { TeamMembership } from './team-membership.service';
import { TeamPolicyRepository } from './team-policy.repository';
import { TeamPolicyService } from './team-policy.service';
import { TeamVaultService } from './team-vault.service';
import { TeamRepository } from './team.repository';
import { TeamsService } from './teams.service';

@Module({
  imports: [CloudConfigModule, CloudMailModule, DatabaseModule, IdentityModule],
  controllers: [TeamAdminController, TeamInvitationsController],
  providers: [
    TeamRepository,
    TeamHostRepository,
    TeamPolicyRepository,
    TeamAuditRepository,
    TeamAccess,
    TeamAudit,
    TeamHosts,
    TeamMembership,
    TeamMembersService,
    TeamPolicyService,
    TeamVaultService,
    TeamsService,
    TeamInvitationsRepository,
    TeamInvitationRegistry,
    TeamInvitationsService,
  ],
  exports: [TeamsService, TeamAccess, TeamAudit, TeamHosts, TeamMembersService, TeamPolicyService, TeamVaultService],
})
export class TeamsModule {}
