import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { UsageLedger } from './usage-ledger';
import { UsageLedgerRepository } from './usage-ledger.repository';

@Module({
  imports: [DatabaseModule],
  providers: [UsageLedgerRepository, UsageLedger],
  exports: [UsageLedger],
})
export class UsageLedgerModule {}
