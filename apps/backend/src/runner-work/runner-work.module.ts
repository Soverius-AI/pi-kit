import { Module } from '@nestjs/common';
import { CloudHostModule } from '../cloud-host/cloud-host.module';
import { PiModule } from '../pi/pi.module';
import { RoomsModule } from '../rooms/rooms.module';
import { ThreadsModule } from '../threads/threads.module';
import { RunnerWorkController } from './runner-work.controller';
import { RunnerWorkService } from './runner-work.service';

@Module({
  imports: [PiModule, ThreadsModule, RoomsModule, CloudHostModule],
  controllers: [RunnerWorkController],
  providers: [RunnerWorkService],
})
export class RunnerWorkModule {}
