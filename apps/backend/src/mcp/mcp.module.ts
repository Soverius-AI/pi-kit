import { Module } from '@nestjs/common';
import { DbModule } from '../db/db.module';
import { PiModule } from '../pi/pi.module';
import { ThreadsModule } from '../threads/threads.module';
import { ConnectorsController } from './connectors.controller';
import { ConnectorsService } from './connectors.service';
import { BrandLogos } from './brand-logos.service';
import { ComposioConnectService } from './composio/composio-connect.service';
import { ComposioController } from './composio/composio.controller';
import { ComposioService } from './composio/composio.service';
import { McpCallService } from './mcp-call.service';
import { McpEditService } from './mcp-edit.service';
import { McpController, McpSandboxController } from './mcp.controller';
import { composioRoomOperations, connectRoute } from './composio/room-reads';
import { RoomOperationRegistry } from './room-operations';
import { McpService } from './mcp.service';

/**
 * The MCP panel and connectors: the servers of a session, their tools and sandboxed apps, the config editor, and
 * connector sign-in.
 */
@Module({
  imports: [DbModule, PiModule, ThreadsModule],
  controllers: [McpController, McpSandboxController, ConnectorsController, ComposioController],
  providers: [
    BrandLogos,
    McpService,
    ConnectorsService,
    McpEditService,
    ComposioService,
    ComposioConnectService,
    McpCallService,
    {
      provide: RoomOperationRegistry,
      inject: [ComposioService, ConnectorsService, ComposioConnectService, McpCallService],
      useFactory: (
        apps: ComposioService,
        connectors: ConnectorsService,
        connect: ComposioConnectService,
        mcp: McpCallService,
      ) =>
        new RoomOperationRegistry(
          [connectRoute],
          [composioRoomOperations(connect, mcp)],
          async () => new Set([...(await apps.readOnlyServers()), ...(await connectors.readOnlyServers())]),
        ),
    },
  ],
  exports: [RoomOperationRegistry, McpService, McpCallService, ComposioConnectService],
})
export class McpModule {}
