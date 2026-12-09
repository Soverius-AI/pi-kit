import { Module } from '@nestjs/common';
import { CloudConfigModule } from '../app/cloud-config.module';
import { DatabaseModule } from '../database/database.module';
import { IdentityModule } from '../identity/identity.module';
import { TeamsModule } from '../teams/teams.module';
import { NotificationDevices } from './notification-devices.service';
import { NotificationRepository } from './notification.repository';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { PushProviders } from './push-providers';

@Module({
  imports: [CloudConfigModule, DatabaseModule, IdentityModule, TeamsModule],
  controllers: [NotificationsController],
  providers: [NotificationRepository, NotificationDevices, NotificationsService, PushProviders],
  exports: [NotificationsService],
})
export class NotificationsModule {}
