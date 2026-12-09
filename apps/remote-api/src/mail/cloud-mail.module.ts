import { Module } from '@nestjs/common';
import { MailModule } from '@nestjs/mail';
import { CloudConfig } from '../app/cloud-config';
import { CloudConfigModule } from '../app/cloud-config.module';
import { CloudMailTransport } from './cloud-mail.transport';

@Module({
  imports: [
    MailModule.forRootAsync({
      imports: [CloudConfigModule],
      inject: [CloudConfig],
      useFactory: (config: CloudConfig) => ({ transport: new CloudMailTransport(config.mail), retry: false }),
      isGlobal: false,
    }),
  ],
  exports: [MailModule],
})
export class CloudMailModule {}
