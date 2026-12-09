import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AccountsModule } from '../accounts/accounts.module';
import { ArchiveModule } from '../archive/archive.module';
import { CredentialsModule } from '../credentials/credentials.module';
import { DatabaseModule } from '../database/database.module';
import { HostsModule } from '../hosts/hosts.module';
import { IdentityModule } from '../identity/identity.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RunnersModule } from '../runners/runners.module';
import { TeamsModule } from '../teams/teams.module';
import { ThreadsModule } from '../threads/threads.module';
import { UsageModule } from '../usage/usage.module';
import { CloudConfigModule } from './cloud-config.module';
import { CloudProblemFilter } from './cloud-problem.filter';
import { HealthController } from './health.controller';

@Module({
  imports: [
    CloudConfigModule,
    DatabaseModule,
    IdentityModule,
    TeamsModule,
    HostsModule,
    ThreadsModule,
    ArchiveModule,
    CredentialsModule,
    RunnersModule,
    UsageModule,
    NotificationsModule,
    AccountsModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: CloudProblemFilter }],
})
export class AppModule {}
