import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { AguiModule } from '../agui/agui.module';
import { DbModule } from '../db/db.module';
import { PiModule } from '../pi/pi.module';
import { ThreadsModule } from '../threads/threads.module';
import { CloudChatReplay } from './cloud-chat-replay';
import { CloudHostPolicyController } from './cloud-host-policy.controller';
import { CloudHostPolicy } from './cloud-host-policy.service';
import { CloudLink } from './cloud-link';
import { CloudModelsController } from './cloud-models.controller';
import { CloudRunPolicy } from './cloud-run-policy';
import { CloudRunPolicyMiddleware } from './cloud-run-policy.middleware';
import { CloudSkills } from './cloud-skills.service';
import { CloudUsageSync } from './cloud-usage-sync';
import { ConnectorKey } from './connector-key';
import { ConnectorKeyGuard } from './connector-key.guard';

@Module({
  imports: [DbModule, PiModule, ThreadsModule, AguiModule],
  controllers: [CloudModelsController, CloudHostPolicyController],
  providers: [
    CloudLink,
    ConnectorKey,
    ConnectorKeyGuard,
    CloudSkills,
    CloudUsageSync,
    CloudHostPolicy,
    CloudRunPolicy,
    CloudRunPolicyMiddleware,
    CloudChatReplay,
  ],
  exports: [CloudLink, ConnectorKey, ConnectorKeyGuard, CloudSkills, CloudRunPolicy],
})
export class CloudHostModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CloudRunPolicyMiddleware).forRoutes(...CloudRunPolicyMiddleware.ROUTES);
  }
}
