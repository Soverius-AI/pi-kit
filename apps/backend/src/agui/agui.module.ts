import { Module } from '@nestjs/common';
import { DbModule } from '../db/db.module';
import { McpModule } from '../mcp/mcp.module';
import { PiModule } from '../pi/pi.module';
import { SnapshotsModule } from '../snapshots/snapshots.module';
import { ThreadsModule } from '../threads/threads.module';
import { PiSessionService } from '../pi/pi-session.service';
import { ThreadStatusService } from '../threads/thread-status.service';
import { createEngineRegistry, EngineRegistry } from './engines/engine-registry';
import { AcpProvidersController } from './engines/acp/acp-providers.controller';
import { FreehandSessions } from './engines/freehand/freehand-agent';
import { AcpSessions } from './engines/acp/acp-agent';
import { AguiController } from './agui.controller';
import { AguiService } from './agui.service';
import { PiAgentRunner } from './pi-agent-runner';
import { GenUiSandboxController } from './genui-sandbox.controller';

/**
 * The AG-UI module: CopilotKit's runtime route (`AguiController`, `AguiService`), the `PiAgentRunner` that runs pi
 * behind it, and the generated UI sandbox frame. The service and the runner are exported so a run can also start
 * without a browser.
 */
@Module({
  imports: [PiModule, DbModule, ThreadsModule, McpModule, SnapshotsModule],
  controllers: [AcpProvidersController, AguiController, GenUiSandboxController],
  providers: [
    AguiService,
    PiAgentRunner,
    AcpSessions,
    FreehandSessions,
    {
      provide: EngineRegistry,
      inject: [ThreadStatusService, PiSessionService, FreehandSessions, AcpSessions],
      useFactory: createEngineRegistry,
    },
  ],
  // `AguiService.runHeadless` starts a run without a browser (a skill verification thread); the runner takes the `pi-bg` agent's runner.
  exports: [AguiService, PiAgentRunner],
})
export class AguiModule {}
