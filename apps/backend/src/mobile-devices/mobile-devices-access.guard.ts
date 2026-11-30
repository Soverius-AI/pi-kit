import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { MobileDevicesCaller } from './mobile-devices-caller';
import { MobileDevicesService } from './mobile-devices.service';

@Injectable()
export class MobileDevicesAccessGuard implements CanActivate {
  constructor(private readonly devices: MobileDevicesService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    await this.devices.admit(MobileDevicesCaller.of(context.switchToHttp().getRequest<Request>()).kind);
    return true;
  }
}
