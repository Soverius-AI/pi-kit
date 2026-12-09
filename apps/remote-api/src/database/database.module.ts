import { Module } from '@nestjs/common';
import { CloudConfigModule } from '../app/cloud-config.module';
import { CloudDatabase } from './cloud-database';

@Module({
  imports: [CloudConfigModule],
  providers: [CloudDatabase],
  exports: [CloudDatabase],
})
export class DatabaseModule {}
