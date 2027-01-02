import { Module } from '@nestjs/common';
import { EnginesModule } from '../agui/engines.module';
import { DbModule } from '../db/db.module';
import { PiModule } from '../pi/pi.module';
import { SessionModule } from '../session/session.module';
import { SnapshotsModule } from '../snapshots/snapshots.module';
import { ThreadsModule } from '../threads/threads.module';
import { TreeController } from './tree.controller';
import { TreeService } from './tree.service';

/** The session graph: `TreeService` over the threads and pi sessions, and `GET /api/threads/:id/tree` and its navigation routes. */
@Module({
  imports: [EnginesModule, DbModule, PiModule, SessionModule, SnapshotsModule, ThreadsModule],
  controllers: [TreeController],
  providers: [TreeService],
  exports: [TreeService],
})
export class TreeModule {}
