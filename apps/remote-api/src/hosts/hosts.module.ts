import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { IdentityModule } from '../identity/identity.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TeamsModule } from '../teams/teams.module';
import { UsageLedgerModule } from '../usage/usage-ledger.module';
import { ConnectorGateway } from './connector.gateway';
import { FleetController } from './fleet.controller';
import { FleetService } from './fleet.service';
import { HostConnectionsService } from './host-connections.service';
import { HostEnrollmentController } from './host-enrollment.controller';
import { HostEnrollmentService } from './host-enrollment.service';
import { HostPolicyController } from './host-policy.controller';
import { HostPolicyService } from './host-policy.service';
import { HostUsageController } from './host-usage.controller';

@Module({
  imports: [DatabaseModule, IdentityModule, TeamsModule, UsageLedgerModule, NotificationsModule],
  controllers: [FleetController, HostPolicyController, HostEnrollmentController, HostUsageController],
  providers: [HostConnectionsService, ConnectorGateway, FleetService, HostPolicyService, HostEnrollmentService],
  exports: [HostConnectionsService, ConnectorGateway],
})
export class HostsModule {}
