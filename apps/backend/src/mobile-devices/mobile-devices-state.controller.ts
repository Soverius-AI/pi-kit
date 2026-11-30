import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  MobileDevicesStateSchema,
  SetMobileDevicesSchema,
  type MobileDevicesState,
  type SetMobileDevices,
} from '@pi-kit/protocol';
import type { Request } from 'express';
import { Fails, Remote, Responds } from '../contract';
import { MobileDevicesCaller } from './mobile-devices-caller';
import {
  MOBILE_DEVICES_CANNOT_HOST,
  MOBILE_DEVICES_MISSING,
  MOBILE_DEVICES_NOT_SHARED,
  MobileDevicesService,
} from './mobile-devices.service';

@ApiTags('mobile-devices')
@Controller('mobile-devices')
export class MobileDevicesStateController {
  constructor(private readonly devices: MobileDevicesService) {}

  @Remote()
  @Get()
  @ApiOperation({
    summary: 'Get mobile devices',
    description:
      'Whether the package is installed and mobile devices are on, whether paired devices and instances may use them, how far the device runtime is installed, ' +
      'and what this computer has for iOS Simulators and Android Emulators. A paired device or instance gets it only while the devices are shared.',
  })
  @Responds(MobileDevicesStateSchema)
  @Fails({ 404: MOBILE_DEVICES_NOT_SHARED })
  async state(@Req() request: Request): Promise<MobileDevicesState> {
    const caller = MobileDevicesCaller.of(request);
    if (caller.remote) await this.devices.admit(caller.kind);
    return this.devices.state();
  }

  @Put()
  @ApiOperation({
    summary: 'Turn mobile devices or their sharing on or off',
    description:
      'Writes the same saved choice as `/mobile-devices on | off`. Turning them on starts the download of the device runtime; turning them off stops the device host ' +
      'and shuts down the devices pi-kit started. The idle sessions are reloaded, so their device tool appears or goes.',
  })
  @Responds(MobileDevicesStateSchema)
  @Fails({ 404: MOBILE_DEVICES_MISSING, 409: MOBILE_DEVICES_CANNOT_HOST })
  set(@Body({ schema: SetMobileDevicesSchema }) body: SetMobileDevices): Promise<MobileDevicesState> {
    return this.devices.set(body);
  }
}
