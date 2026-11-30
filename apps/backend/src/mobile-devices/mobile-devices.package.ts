import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { MetaRepository } from '../db/meta.repository';
import { PiKitPackage } from '../plugins/pi-kit-package';

export const MOBILE_DEVICES_PACKAGE = '@pi-kit/mobile-devices';

export type MobileDevicesHostModule = typeof import('@pi-kit/mobile-devices');

@Injectable()
export class MobileDevicesPackage extends PiKitPackage<MobileDevicesHostModule> implements OnModuleInit {
  private readonly log = new Logger('MobileDevices');

  constructor(meta: MetaRepository) {
    super(meta, {
      name: MOBILE_DEVICES_PACKAGE,
      folder: 'mobile-devices',
      entry: 'dist/host.js',
      setting: 'mobileDevices',
      env: 'PI_KIT_MOBILE_DEVICES_PACKAGE',
      label: 'mobile-devices',
    });
  }

  onModuleInit(): void {
    void this.ensureInstalled().catch((error: unknown) =>
      this.log.warn(
        `Could not install the mobile-devices package: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }

  hostModule(): Promise<MobileDevicesHostModule | undefined> {
    return this.load();
  }
}
