import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { IdentityModule } from '../identity/identity.module';
import { CloudMailModule } from '../mail/cloud-mail.module';
import { RunnersModule } from '../runners/runners.module';
import { TeamsModule } from '../teams/teams.module';
import { UsageEmailService } from './usage-email.service';
import { UsageReader } from './usage-reader.service';
import { UsageController } from './usage.controller';
import { UsageReportsService } from './usage-reports.service';
import { UsageRepository } from './usage.repository';

@Module({
  imports: [DatabaseModule, IdentityModule, TeamsModule, RunnersModule, CloudMailModule],
  controllers: [UsageController],
  providers: [UsageReportsService, UsageReader, UsageRepository, UsageEmailService],
})
export class UsageModule {}
