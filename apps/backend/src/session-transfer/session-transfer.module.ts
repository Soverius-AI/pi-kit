import { Module } from '@nestjs/common';
import { CloudHostModule } from '../cloud-host/cloud-host.module';
import { DbModule } from '../db/db.module';
import { PiModule } from '../pi/pi.module';
import { ThreadsModule } from '../threads/threads.module';
import { SessionTransferController } from './session-transfer.controller';
import { SessionTransferService } from './session-transfer.service';

@Module({
  imports: [DbModule, PiModule, ThreadsModule, CloudHostModule],
  controllers: [SessionTransferController],
  providers: [SessionTransferService],
})
export class SessionTransferModule {}
