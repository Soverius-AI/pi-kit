import { Module } from '@nestjs/common';
import { CloudConfig } from './cloud-config';

@Module({
  providers: [{ provide: CloudConfig, useFactory: () => CloudConfig.fromProcess() }],
  exports: [CloudConfig],
})
export class CloudConfigModule {}
