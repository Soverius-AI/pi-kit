import { TestBed } from '@angular/core/testing';
import { CloudNativeError, CloudPlatform, type CloudAppLock } from '@pi-kit/remote-platform';
import { MobileAppLockSettings } from './mobile-app-lock-settings';

describe('MobileAppLockSettings', () => {
  const available: CloudAppLock = { enabled: false, available: true, method: 'Biometrics' };
  const settled = async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  };
  const draw = async (platform: Partial<CloudPlatform>) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useValue: platform }] });
    const fixture = TestBed.createComponent(MobileAppLockSettings);
    const page: HTMLElement = fixture.nativeElement;
    const refresh = async () => {
      await settled();
      fixture.detectChanges();
    };
    fixture.detectChanges();
    await refresh();
    return {
      refresh,
      problem: () => page.querySelector('pk-notice')?.textContent?.trim() ?? '',
      toggle: () => page.querySelector<HTMLInputElement>('input[role="switch"]'),
    };
  };

  it.each([
    ['app-lock.locked', 'Unlock pi-kit before changing App lock.'],
    ['unknown', 'Could not change App lock.'],
  ] as const)('keeps App lock off after a failed change (%s)', async (code, message) => {
    const view = await draw({
      appLock: async () => available,
      setAppLock: () => Promise.reject(new CloudNativeError(code)),
    });
    view.toggle()?.dispatchEvent(new Event('change'));
    await view.refresh();
    expect(view.problem()).toBe(message);
    expect(view.toggle()?.checked).toBe(false);
  });

  it.each([
    ['app-lock.unavailable', 'App lock is unavailable.'],
    ['unknown', 'Could not check device biometrics.'],
  ] as const)('hides the toggle after a failed availability check (%s)', async (code, message) => {
    const view = await draw({ appLock: () => Promise.reject(new CloudNativeError(code)) });
    expect(view.problem()).toBe(message);
    expect(view.toggle()).toBeNull();
  });
});
