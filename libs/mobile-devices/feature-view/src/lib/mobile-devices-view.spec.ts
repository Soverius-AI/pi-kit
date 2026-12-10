import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { UiStore } from '@pi-kit/data-access';
import {
  MobileDeviceSession,
  MobileDevicesStore,
  type MobileDeviceFrame,
  type MobileDeviceSessionStatus,
} from '@pi-kit/mobile-devices/data';
import type {
  MobileDevice,
  MobileDeviceBezel,
  MobileDeviceDriver,
  MobileDevicePostures,
  MobileDevicesState,
} from '@pi-kit/protocol';
import { MobileDeviceScreen } from './mobile-device-screen';
import { MobileDevicesView } from './mobile-devices-view';

describe('MobileDevicesView', () => {
  const base: MobileDevicesState = {
    installed: true,
    enabled: true,
    shareWithPeers: false,
    platform: 'darwin',
    runtime: { status: 'ready', done: 0, total: 0, error: null },
    support: { ios: { supported: true, missing: [] }, android: { supported: true, missing: [] } },
    running: false,
  };
  const devices: MobileDevice[] = [
    {
      id: 'A',
      name: 'iPhone 17',
      platform: 'ios',
      status: 'shutdown',
      osVersion: 'iOS 27.0',
      held: false,
      driver: null,
    },
    { id: 'B', name: 'Pixel 9', platform: 'android', status: 'booted', held: false, driver: null },
  ];
  const state = signal<MobileDevicesState | undefined>(base);
  const store = {
    state,
    devices: signal<MobileDevice[]>(devices),
    busy: signal(false),
    listing: signal(false),
    error: signal<string | undefined>(undefined),
    enabled: computed(() => state()?.enabled === true),
    installing: computed(() => state()?.enabled === true && state()?.runtime.status === 'installing'),
    ready: computed(() => state()?.enabled === true && state()?.runtime.status === 'ready'),
    load: vi.fn(async () => undefined),
    loadDevices: vi.fn(async () => true),
  };
  let sink: ((frame: MobileDeviceFrame) => void) | undefined;
  const session = {
    status: signal<MobileDeviceSessionStatus>('idle'),
    deviceId: signal<string | undefined>(undefined),
    driver: signal<MobileDeviceDriver>(null),
    error: signal<string | undefined>(undefined),
    postures: signal<MobileDevicePostures>(MobileDeviceSession.NO_POSTURES),
    bezel: signal<MobileDeviceBezel | undefined>(undefined),
    pendingAngle: signal<number | undefined>(undefined),
    pendingPosture: signal<string | undefined>(undefined),
    live: computed((): boolean => session.status() === 'live'),
    locked: computed((): boolean => session.status() !== 'live' || session.driver() === 'agent'),
    bend: vi.fn(),
    fold: vi.fn(),
    rotate: vi.fn(),
    open: vi.fn((deviceId: string, onFrame: (frame: MobileDeviceFrame) => void) => {
      sink = onFrame;
      session.deviceId.set(deviceId);
      session.status.set('starting');
    }),
    close: vi.fn(() => {
      session.deviceId.set(undefined);
      session.status.set('idle');
    }),
    release: vi.fn(async () => session.close()),
    send: vi.fn(),
    rendered: vi.fn(),
  };
  const ui = { openSettings: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    state.set(base);
    store.devices.set(devices);
    store.error.set(undefined);
    session.status.set('idle');
    session.deviceId.set(undefined);
    session.driver.set(null);
    session.error.set(undefined);
    session.postures.set(MobileDeviceSession.NO_POSTURES);
    session.bezel.set(undefined);
    session.pendingAngle.set(undefined);
    session.pendingPosture.set(undefined);
    sink = undefined;
    vi.stubGlobal('VideoDecoder', class {});
    vi.stubGlobal('EncodedVideoChunk', class {});
    TestBed.configureTestingModule({
      providers: [
        { provide: MobileDevicesStore, useValue: store },
        { provide: UiStore, useValue: ui },
      ],
    });
    TestBed.overrideComponent(MobileDevicesView, {
      set: { providers: [{ provide: MobileDeviceSession, useValue: session }] },
    });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  const render = () => {
    const fixture = TestBed.createComponent(MobileDevicesView);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const find = (id: string) => element.querySelector<HTMLElement>(`[data-testid=${id}]`);
    return { fixture, element, find };
  };

  it('points to Settings while mobile devices are off', () => {
    state.set({ ...base, enabled: false });
    const { element, find } = render();
    expect(element.textContent).toContain('Mobile devices are off');
    expect(find('mobile-device-picker')).toBeNull();
    find('mobile-devices-open-settings')?.click();
    expect(ui.openSettings).toHaveBeenCalledWith('mobile-devices');
    expect(store.loadDevices).not.toHaveBeenCalled();
  });

  it('shows how far the runtime download is', () => {
    state.set({ ...base, runtime: { status: 'installing', done: 40, total: 141, error: null } });
    const { find } = render();
    expect(find('mobile-devices-installing')?.textContent).toContain('40 of 141');
  });

  it('says why the runtime could not be installed', () => {
    state.set({ ...base, runtime: { status: 'failed', done: 0, total: 0, error: 'relay does not match' } });
    const { element } = render();
    expect(element.textContent).toContain('The device runtime could not be installed');
    expect(element.textContent).toContain('relay does not match');
  });

  it('lists the devices and starts the chosen one', () => {
    const { fixture, element, find } = render();
    expect(store.load).toHaveBeenCalled();
    expect(store.loadDevices).toHaveBeenCalled();
    const options = [...element.querySelectorAll('option')].map((option) =>
      option.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(options).toEqual(['iPhone 17 · iOS 27.0', 'Pixel 9 (running)']);
    const picker = find('mobile-device-picker') as HTMLSelectElement;
    picker.value = 'B';
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    find('mobile-device-start')?.click();
    fixture.detectChanges();
    expect(session.open).toHaveBeenCalledWith('B', expect.any(Function));
    expect(find('mobile-device-starting')?.textContent).toContain('Starting Pixel 9');
    expect(find('mobile-device-screen')).not.toBeNull();
    expect(picker.disabled).toBe(true);
  });

  it('sends the hardware buttons while live and pauses them while pi drives', () => {
    const { fixture, element, find } = render();
    find('mobile-device-start')?.click();
    session.status.set('live');
    fixture.detectChanges();
    expect(find('mobile-device-starting')).toBeNull();
    const home = element.querySelector<HTMLButtonElement>('button[aria-label="Home"]');
    home?.click();
    expect(session.send).toHaveBeenCalledWith({ kind: 'button', name: 'home' });
    session.driver.set('agent');
    fixture.detectChanges();
    expect(find('mobile-device-agent')?.textContent).toContain('pi is operating this device');
    expect(home?.disabled).toBe(true);
  });

  it('offers the postures of a device that folds, and none for one that does not', () => {
    const { fixture, find } = render();
    find('mobile-device-start')?.click();
    session.status.set('live');
    fixture.detectChanges();
    expect(find('mobile-device-postures')).toBeNull();
    session.postures.set({
      postures: [
        { id: 'closed', label: 'Folded' },
        { id: 'open', label: 'Unfolded' },
      ],
      current: 'open',
      rotation: 90,
      angle: null,
    });
    fixture.detectChanges();
    const folded = find('mobile-device-posture-closed') as HTMLButtonElement;
    const unfolded = find('mobile-device-posture-open') as HTMLButtonElement;
    expect([folded.textContent?.trim(), unfolded.textContent?.trim()]).toEqual(['Folded', 'Unfolded']);
    expect(unfolded.getAttribute('aria-checked')).toBe('true');
    folded.click();
    expect(session.fold).toHaveBeenCalledWith('closed');
    session.pendingPosture.set('closed');
    fixture.detectChanges();
    expect(folded.getAttribute('aria-checked')).toBe('true');
    expect([folded.disabled, unfolded.disabled]).toEqual([true, true]);
    session.pendingPosture.set(undefined);
    session.driver.set('agent');
    fixture.detectChanges();
    expect(folded.disabled).toBe(true);
  });

  it('turns an iOS device left and right from the footer, and offers no turn for an Android one', () => {
    const { fixture, find } = render();
    find('mobile-device-start')?.click();
    session.status.set('live');
    fixture.detectChanges();
    find('mobile-device-rotate-left')?.click();
    find('mobile-device-rotate-right')?.click();
    expect(session.rotate.mock.calls).toEqual([['counterclockwise'], ['clockwise']]);
    store.devices.set(devices.filter((device) => device.platform === 'android'));
    fixture.detectChanges();
    expect(find('mobile-device-rotate-left')).toBeNull();
  });

  it('folds the inner display at the opening angle, and draws the outer display of a closed device flat', () => {
    const { fixture, find } = render();
    find('mobile-device-start')?.click();
    session.status.set('live');
    const postures = [
      { id: 'closed', label: 'Folded' },
      { id: 'open', label: 'Unfolded' },
    ];
    session.postures.set({ postures, current: 'open', rotation: 0, angle: 180 });
    fixture.detectChanges();
    const screen = fixture.debugElement.query(By.directive(MobileDeviceScreen)).componentInstance as MobileDeviceScreen;
    expect(screen.angle()).toBe(180);
    session.pendingAngle.set(90);
    fixture.detectChanges();
    expect(screen.angle()).toBe(90);
    session.pendingAngle.set(undefined);
    session.postures.set({ postures, current: 'closed', rotation: 0, angle: 30 });
    fixture.detectChanges();
    expect(screen.angle()).toBeNull();
  });

  it('opens a slider for the opening angle from the footer where the hinge can be set', () => {
    const { fixture, find } = render();
    find('mobile-device-start')?.click();
    session.status.set('live');
    fixture.detectChanges();
    expect(find('mobile-device-controls')).not.toBeNull();
    expect(find('mobile-device-hinge-toggle')).toBeNull();
    session.postures.set({
      postures: [
        { id: 'closed', label: 'Folded' },
        { id: 'open', label: 'Unfolded' },
      ],
      current: 'open',
      rotation: 90,
      angle: 180,
    });
    fixture.detectChanges();
    expect(find('mobile-device-postures')).toBeNull();
    expect(find('mobile-device-hinge')).toBeNull();
    const toggle = find('mobile-device-hinge-toggle') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const slider = find('mobile-device-hinge') as HTMLInputElement;
    expect(slider.value).toBe('100');
    expect(find('mobile-device-hinge-value')?.textContent).toBe('100 %');
    slider.value = '50';
    slider.dispatchEvent(new Event('input'));
    expect(session.bend).toHaveBeenCalledWith(90);
    session.pendingAngle.set(90);
    fixture.detectChanges();
    expect(find('mobile-device-hinge-value')?.textContent).toBe('50 %');
    expect(slider.style.getPropertyValue('--fill')).toBe('50%');
    expect(slider.disabled).toBe(false);
    find('mobile-device-posture-closed')?.click();
    expect(session.bend).toHaveBeenLastCalledWith(0);
    find('mobile-device-posture-open')?.click();
    expect(session.bend).toHaveBeenLastCalledWith(180);
    expect(session.fold).not.toHaveBeenCalled();
    session.driver.set('agent');
    fixture.detectChanges();
    expect(slider.disabled).toBe(true);
    session.driver.set(null);
    fixture.detectChanges();
    toggle.click();
    fixture.detectChanges();
    expect(find('mobile-device-hinge')).toBeNull();
    toggle.click();
    session.postures.set(MobileDeviceSession.NO_POSTURES);
    fixture.detectChanges();
    expect(find('mobile-device-hinge-panel')).toBeNull();
  });

  it('shows a device that is already running for this computer, once', async () => {
    store.loadDevices.mockImplementationOnce(async () => {
      store.devices.set([devices[0], { ...devices[1], held: true }]);
      return true;
    });
    const { fixture, find } = render();
    expect(session.open).not.toHaveBeenCalled();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(session.open).toHaveBeenCalledTimes(1);
    expect(session.open).toHaveBeenCalledWith('B', expect.any(Function));
    expect((find('mobile-device-picker') as HTMLSelectElement).value).toBe('B');
    session.close();
    store.devices.set([{ ...devices[0], held: true }, devices[1]]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(session.open).toHaveBeenCalledTimes(1);
  });

  it('releases the device on Stop and reads the list again', async () => {
    const { fixture, find } = render();
    find('mobile-device-start')?.click();
    session.status.set('live');
    fixture.detectChanges();
    store.loadDevices.mockClear();
    find('mobile-device-stop')?.click();
    await fixture.whenStable();
    expect(session.release).toHaveBeenCalled();
    expect(store.loadDevices).toHaveBeenCalled();
  });

  it('stops streaming while hidden and picks the device up again when shown', () => {
    const { fixture, find } = render();
    find('mobile-device-start')?.click();
    session.status.set('live');
    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    expect(session.close).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    expect(session.open).toHaveBeenCalledTimes(2);
    expect(session.open).toHaveBeenLastCalledWith('A', expect.any(Function));
    expect(sink).toBeTypeOf('function');
  });

  it('closes the stream when mobile devices are switched off elsewhere', () => {
    const { fixture, find } = render();
    find('mobile-device-start')?.click();
    session.status.set('live');
    fixture.detectChanges();
    state.set({ ...base, enabled: false });
    fixture.detectChanges();
    expect(session.close).toHaveBeenCalled();
  });

  it('says so when this window cannot decode video', () => {
    vi.stubGlobal('VideoDecoder', undefined);
    const { element } = render();
    expect(element.textContent).toContain('cannot decode the device stream');
  });
});
