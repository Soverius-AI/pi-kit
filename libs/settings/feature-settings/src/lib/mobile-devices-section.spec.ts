import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MobileDevicesStore } from '@pi-kit/mobile-devices/api';
import type { MobileDevicesState } from '@pi-kit/protocol';
import { SettingsStore } from '@pi-kit/settings/data';
import { MobileDevicesSection } from './mobile-devices-section';

describe('Settings › Mobile devices', () => {
  const base: MobileDevicesState = {
    installed: true,
    enabled: false,
    shareWithPeers: false,
    platform: 'darwin',
    runtime: { status: 'missing', done: 0, total: 0, error: null },
    support: { ios: { supported: true, missing: [] }, android: { supported: false, missing: ['android-sdk'] } },
    running: false,
  };
  const state = signal<MobileDevicesState | undefined>(base);
  const devices = {
    own: state,
    busy: signal(false),
    ownError: signal<string | undefined>(undefined),
    ownInstalling: computed(() => state()?.enabled === true && state()?.runtime.status === 'installing'),
    loadOwn: vi.fn(async () => undefined),
    set: vi.fn(async () => undefined),
  };
  const ids = ['mobile-devices', 'mobile-devices-share', 'mobile-devices-platforms'];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    state.set(base);
    devices.ownError.set(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: MobileDevicesStore, useValue: devices },
        {
          provide: SettingsStore,
          useValue: {
            matches: () => new Set(ids),
            shows: (...wanted: string[]) => wanted.some((id) => ids.includes(id)),
          },
        },
      ],
    });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  const render = () => {
    const fixture = TestBed.createComponent(MobileDevicesSection);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const find = (id: string) => element.querySelector<HTMLElement>(`[data-testid=${id}]`);
    return { fixture, element, find };
  };

  it('is off until switched on, says what gets downloaded and hides sharing until then', () => {
    const { element, find } = render();
    expect(devices.loadOwn).toHaveBeenCalled();
    expect(find('mobile-devices-state')?.textContent).toContain('off');
    expect(element.textContent).toContain('downloads a device runtime');
    expect(find('mobile-devices-share')).toBeNull();
    (find('mobile-devices-toggle') as HTMLInputElement).click();
    expect(devices.set).toHaveBeenCalledWith({ enabled: true });
  });

  it('follows the runtime download and stops asking once it is there', async () => {
    state.set({ ...base, enabled: true, runtime: { status: 'installing', done: 35, total: 141, error: null } });
    const { fixture, find } = render();
    expect(find('mobile-devices-state')?.textContent).toContain('installing 35/141');
    devices.loadOwn.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(devices.loadOwn).toHaveBeenCalledTimes(2);
    state.set({ ...base, enabled: true, runtime: { status: 'ready', done: 0, total: 0, error: null } });
    fixture.detectChanges();
    expect(find('mobile-devices-state')?.textContent).toContain('on');
    devices.loadOwn.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(devices.loadOwn).not.toHaveBeenCalled();
  });

  it('offers sharing with paired instances once on', () => {
    state.set({ ...base, enabled: true, runtime: { status: 'ready', done: 0, total: 0, error: null } });
    const { find } = render();
    const share = find('mobile-devices-share') as HTMLInputElement;
    expect(share.checked).toBe(false);
    share.click();
    expect(devices.set).toHaveBeenCalledWith({ shareWithPeers: true });
  });

  it('shows why the runtime failed', () => {
    state.set({
      ...base,
      enabled: true,
      runtime: { status: 'failed', done: 0, total: 0, error: 'relay does not match its pinned integrity.' },
    });
    const { find } = render();
    expect(find('mobile-devices-state')?.textContent).toContain('runtime failed');
    expect(find('mobile-devices-runtime-error')?.textContent).toContain('pinned integrity');
  });

  it('says what this computer can run and what is missing', () => {
    const { find } = render();
    expect(find('mobile-devices-ios')?.textContent).toContain('available');
    expect(find('mobile-devices-android')?.textContent).toContain('not available');
    expect(find('mobile-devices-android')?.textContent).toContain('Needs the Android SDK');
  });

  it('explains itself where nothing can be hosted and points to a paired Mac', () => {
    state.set({
      ...base,
      support: {
        ios: { supported: false, missing: ['mac'] },
        android: { supported: false, missing: ['android-sdk', 'verified-system'] },
      },
    });
    const { find } = render();
    expect(find('mobile-devices-cannot-host')?.textContent).toContain('paired Mac');
    expect((find('mobile-devices-toggle') as HTMLInputElement).disabled).toBe(true);
    expect(find('mobile-devices-android')?.textContent).toContain('PI_KIT_MOBILE_DEVICES_EXPERIMENTAL=1');
    expect(find('mobile-devices-ios')?.textContent).toContain('Needs a Mac');
  });

  it('says when pi has no package and keeps the switch off limits', () => {
    state.set({ ...base, installed: false });
    const { find } = render();
    expect(find('mobile-devices-not-installed')).not.toBeNull();
    expect((find('mobile-devices-toggle') as HTMLInputElement).disabled).toBe(true);
    expect(find('mobile-devices-platforms')).toBeNull();
  });
});
