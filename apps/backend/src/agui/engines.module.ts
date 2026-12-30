import { Module } from '@nestjs/common';
import { DbModule } from '../db/db.module';
import { PiModule } from '../pi/pi.module';
import { PiSessionService } from '../pi/pi-session.service';
import { ThreadStatusService } from '../threads/thread-status.service';
import { ThreadsModule } from '../threads/threads.module';
import { AcpSessions } from './engines/acp/acp-agent';
import { createEngineRegistry, EngineRegistry } from './engines/engine-registry';

/** One registry per host, shared by run admission and history reads. */
@Module({
  imports: [DbModule, PiModule, ThreadsModule],
  providers: [
    AcpSessions,
    {
      provide: EngineRegistry,
      inject: [ThreadStatusService, PiSessionService, AcpSessions],
      useFactory: createEngineRegistry,
    },
  ],
  exports: [EngineRegistry, AcpSessions],
})
export class EnginesModule {}
