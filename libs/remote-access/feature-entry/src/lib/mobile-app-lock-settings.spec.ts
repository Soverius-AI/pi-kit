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

  it('shows the sentence of the code the app rejected the change with', async () => {
    const view = await draw({
      appLock: () => Promise.resolve(available),
      setAppLock: () => Promise.reject(new CloudNativeError('app-lock.locked')),
    });
    view.toggle()?.dispatchEvent(new Event('change'));
    await view.refresh();
    expect(view.problem()).toBe('Unlock pi-kit before changing App lock.');
    expect(view.toggle()?.checked).toBe(false);
  });

  it('shows that App lock could not be changed when the app gives no known code', async () => {
    const view = await draw({
      appLock: () => Promise.resolve(available),
      setAppLock: () => Promise.reject(new CloudNativeError('unknown')),
    });
    view.toggle()?.dispatchEvent(new Event('change'));
    await view.refresh();
    expect(view.problem()).toBe('Could not change App lock.');
  });

  it('shows the sentence of the code the app rejected the check with', async () => {
    const view = await draw({ appLock: () => Promise.reject(new CloudNativeError('app-lock.unavailable')) });
    expect(view.problem()).toBe('App lock is unavailable.');
    expect(view.toggle()).toBeNull();
  });

  it('shows that biometrics could not be checked when the app gives no known code', async () => {
    const view = await draw({ appLock: () => Promise.reject(new CloudNativeError('unknown')) });
    expect(view.problem()).toBe('Could not check device biometrics.');
  });
});
