import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { PeerProxy } from '../peers/peer-proxy';
import { MobileDevicesAccessGuard } from './mobile-devices-access.guard';
import { MobileDevicesCaller } from './mobile-devices-caller';
import type { MobileDevicesPackage } from './mobile-devices.package';
import { MOBILE_DEVICES_NOT_SHARED, MOBILE_DEVICES_OFF, MobileDevicesService } from './mobile-devices.service';

describe('who may use the mobile devices of this computer', () => {
  const OWNER = {};
  const PEER = { [PeerProxy.CALLER_HEADER]: '0b0e3d0c-6f0a-4c56-9a0a-3f1e0c8f7a11' };
  const PHONE = { 'x-pi-device-id': 'phone-1' };
  const PHONE_CLAIMING_A_PEER = { ...PHONE, ...PEER };

  function guard(preferences: { enabled: boolean; shareWithPeers: boolean } | undefined) {
    const pkg = {
      hostModule: async () =>
        preferences
          ? {
              MobileDevicesSettings: class {
                read() {
                  return preferences;
                }
              },
            }
          : undefined,
    } as unknown as MobileDevicesPackage;
    const service = new MobileDevicesService(pkg, {} as never, {} as never, { dataDir: '/data' } as never);
    const instance = new MobileDevicesAccessGuard(service);
    return (headers: Record<string, string>) =>
      instance.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ headers }) as unknown as Request }),
      } as unknown as ExecutionContext);
  }

  it('tells the owner, a paired instance and a paired device apart', () => {
    const of = (headers: Record<string, string>) => MobileDevicesCaller.of({ headers } as unknown as Request);
    expect(of(OWNER)).toMatchObject({ kind: 'owner' });
    expect(of(OWNER).remote).toBe(false);
    expect(of(PEER)).toMatchObject({ kind: 'peer', id: '0b0e3d0c-6f0a-4c56-9a0a-3f1e0c8f7a11', remote: true });
    expect(of(PEER).label).toBe('paired instance 0b0e3d0c-6f0a-4c56-9a0a-3f1e0c8f7a11');
    expect(of(PHONE)).toMatchObject({ kind: 'device', id: 'phone-1', remote: true });
    expect(of(PHONE).label).toBe('paired device phone-1');
    expect(of(PHONE_CLAIMING_A_PEER)).toMatchObject({ kind: 'device' });
    expect(() => of({ 'x-pi-device-id': 'not a valid id!' })).toThrow(ForbiddenException);
  });

  it('answers nobody while mobile devices are off or the package is gone', async () => {
    for (const preferences of [{ enabled: false, shareWithPeers: false }, undefined]) {
      const allow = guard(preferences);
      for (const headers of [OWNER, PEER, PHONE])
        await expect(allow(headers)).rejects.toMatchObject({ status: 404, message: MOBILE_DEVICES_OFF });
    }
  });

  it('lets only the owner in while the devices are not shared', async () => {
    const allow = guard({ enabled: true, shareWithPeers: false });
    await expect(allow(OWNER)).resolves.toBe(true);
    for (const headers of [PEER, PHONE, PHONE_CLAIMING_A_PEER])
      await expect(allow(headers)).rejects.toMatchObject({ status: 404, message: MOBILE_DEVICES_NOT_SHARED });
  });

  it('lets paired instances and paired devices in once shared', async () => {
    const allow = guard({ enabled: true, shareWithPeers: true });
    for (const headers of [OWNER, PEER, PHONE, PHONE_CLAIMING_A_PEER]) await expect(allow(headers)).resolves.toBe(true);
  });
});
