import { Module } from '@nestjs/common';
import { CloudConfigModule } from '../app/cloud-config.module';
import { DatabaseModule } from '../database/database.module';
import { IdentityModule } from '../identity/identity.module';
import { TeamsModule } from '../teams/teams.module';
import { UsageLedgerModule } from '../usage/usage-ledger.module';
import { GitHubPublisher } from './github-publisher';
import { RunnerAgentService } from './runner-agent.service';
import { RunnerMachineRepository } from './runner-machine.repository';
import { RunnerQueueRepository } from './runner-queue.repository';
import { RunnerReportRepository } from './runner-report.repository';
import { RunnerAdminController, RunnerAgentController } from './runners.controller';
import { RunnersService } from './runners.service';

@Module({
  imports: [CloudConfigModule, DatabaseModule, IdentityModule, TeamsModule, UsageLedgerModule],
  controllers: [RunnerAdminController, RunnerAgentController],
  providers: [
    RunnerMachineRepository,
    RunnerQueueRepository,
    RunnerReportRepository,
    GitHubPublisher,
    RunnerAgentService,
    RunnersService,
  ],
  exports: [RunnersService],
})
export class RunnersModule {}
