import { Module } from '@nestjs/common';
import { DbModule } from '../db/db.module';
import { PiModule } from '../pi/pi.module';
import { MobileDevicesAccessGuard } from './mobile-devices-access.guard';
import { MobileDevicesStateController } from './mobile-devices-state.controller';
import { MobileDevicesController } from './mobile-devices.controller';
import { MobileDevicesPackage } from './mobile-devices.package';
import { MobileDevicesService } from './mobile-devices.service';
import { MobileDevicesTool } from './mobile-devices-tool';

@Module({
  imports: [DbModule, PiModule],
  controllers: [MobileDevicesStateController, MobileDevicesController],
  providers: [MobileDevicesPackage, MobileDevicesService, MobileDevicesTool, MobileDevicesAccessGuard],
})
export class MobileDevicesModule {}
