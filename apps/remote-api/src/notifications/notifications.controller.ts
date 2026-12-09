import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Put } from '@nestjs/common';
import { RemoteNotificationDeviceSchema } from '@pi-kit/remote-protocol';
import { RequestInput } from '../app/request-input';
import { NotificationsService } from './notifications.service';

@Controller('api/remote/cloud/notifications')
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get()
  capabilities(@Headers('authorization') authorization: string | undefined) {
    this.notifications.mobileAccount(authorization);
    return this.notifications.platforms;
  }

  @Put()
  @HttpCode(204)
  register(@Headers('authorization') authorization: string | undefined, @Body() input: unknown): Promise<void> {
    const account = this.notifications.mobileAccount(authorization);
    const device = RequestInput.parse(
      RemoteNotificationDeviceSchema,
      input,
      'notification.token-invalid',
      'Invalid mobile notification token.',
    );
    return this.notifications.register(account, device);
  }

  @Delete()
  @HttpCode(204)
  remove(@Headers('authorization') authorization: string | undefined): Promise<void> {
    return this.notifications.unregister(this.notifications.mobileAccount(authorization));
  }
}
