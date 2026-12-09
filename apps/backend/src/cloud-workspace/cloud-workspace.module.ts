import { Module } from '@nestjs/common';
import { CloudHostModule } from '../cloud-host/cloud-host.module';
import { DbModule } from '../db/db.module';
import { PiModule } from '../pi/pi.module';
import { SetupModule } from '../setup/setup.module';
import { SkillsModule } from '../skills/skills.module';
import { ThreadsModule } from '../threads/threads.module';
import { CloudWorkspaceEnabledGuard } from './cloud-workspace-enabled.guard';
import { CloudWorkspaceController } from './cloud-workspace.controller';
import { CloudWorkspaceService } from './cloud-workspace.service';
import { WorkspaceCheckoutService } from './workspace-checkout.service';
import { WorkspaceConfigurationService } from './workspace-configuration.service';
import { WorkspaceLocalRuntime } from './workspace-local-runtime';
import { WorkspaceLocalServer } from './workspace-local-server';
import { WorkspaceLogins } from './workspace-logins';
import { WorkspaceModelSettings } from './workspace-model-settings';
import { WorkspaceSkillSettings } from './workspace-skill-settings';

@Module({
  imports: [DbModule, PiModule, ThreadsModule, SkillsModule, CloudHostModule, SetupModule],
  controllers: [CloudWorkspaceController],
  providers: [
    CloudWorkspaceService,
    WorkspaceCheckoutService,
    WorkspaceConfigurationService,
    WorkspaceModelSettings,
    WorkspaceLogins,
    WorkspaceSkillSettings,
    WorkspaceLocalServer,
    WorkspaceLocalRuntime,
    CloudWorkspaceEnabledGuard,
  ],
})
export class CloudWorkspaceModule {}
