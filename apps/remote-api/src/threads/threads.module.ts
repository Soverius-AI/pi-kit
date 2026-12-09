import { Module } from '@nestjs/common';
import { CloudConfigModule } from '../app/cloud-config.module';
import { CredentialsModule } from '../credentials/credentials.module';
import { HostsModule } from '../hosts/hosts.module';
import { IdentityModule } from '../identity/identity.module';
import { TeamsModule } from '../teams/teams.module';
import { UsageLedgerModule } from '../usage/usage-ledger.module';
import { AuthorizedDispatch } from './authorized-dispatch.service';
import { LiveGrantWatch } from './live-grant-watch.service';
import { ThreadsService } from './threads.service';
import { ThreadTransfersController } from './thread-transfers.controller';
import { ThreadTransfersService } from './thread-transfers.service';
import { ThreadsController } from './threads.controller';
import { WorkbenchTickets } from './workbench-tickets';
import { WorkbenchController } from './workbench.controller';
import { WorkbenchService } from './workbench.service';
import { HostCheckoutsController } from './host-checkouts.controller';
import { HostCheckoutsService } from './host-checkouts.service';
import { HostConfigurationController } from './host-configuration.controller';
import { HostConfigurationService } from './host-configuration.service';
import { HostThreadsController } from './host-threads.controller';
import { HostThreadsService } from './host-threads.service';

@Module({
  imports: [CloudConfigModule, IdentityModule, TeamsModule, HostsModule, CredentialsModule, UsageLedgerModule],
  controllers: [
    ThreadsController,
    ThreadTransfersController,
    HostThreadsController,
    HostConfigurationController,
    HostCheckoutsController,
    WorkbenchController,
  ],
  providers: [
    AuthorizedDispatch,
    LiveGrantWatch,
    WorkbenchTickets,
    WorkbenchService,
    ThreadsService,
    ThreadTransfersService,
    HostThreadsService,
    HostConfigurationService,
    HostCheckoutsService,
  ],
})
export class ThreadsModule {}
