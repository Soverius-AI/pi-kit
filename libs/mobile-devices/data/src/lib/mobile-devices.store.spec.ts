import { TestBed } from '@angular/core/testing';
import {
  EntryApiClient,
  WORKBENCH,
  mobileDevicesList,
  mobileDevicesStateSet,
  mobileDevicesStateState,
  provideMockApi,
} from '@pi-kit/api';
import type { MobileDevice, MobileDevicesState } from '@pi-kit/protocol';
import { MobileDevicesStore } from './mobile-devices.store';

describe('MobileDevicesStore', () => {
  const state = (change: Partial<MobileDevicesState> = {}): MobileDevicesState => ({
    installed: true,
    enabled: false,
    shareWithPeers: false,
    platform: 'darwin',
    runtime: { status: 'missing', done: 0, total: 0, error: null },
    support: { ios: { supported: true, missing: [] }, android: { supported: false, missing: ['android-sdk'] } },
    running: false,
    ...change,
  });
  const device: MobileDevice = {
    id: 'A',
    name: 'iPhone 17',
    platform: 'ios',
    status: 'shutdown',
    held: false,
    driver: null,
  };
  let current: MobileDevicesState;
  const read = vi.fn(async () => current);
  const write = vi.fn(async (body: Partial<MobileDevicesState>) => (current = state({ ...current, ...body })));
  const list = vi.fn(async () => [device]);

  beforeEach(() => {
    current = state();
    for (const mock of [read, write, list]) mock.mockClear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        ...provideMockApi([
          [mobileDevicesStateState, read, () => []],
          [mobileDevicesStateSet, write, (o) => [o.body]],
          [mobileDevicesList, list, () => []],
        ]),
      ],
    });
  });

  it('reads the state and knows when devices can be used', async () => {
    const store = TestBed.inject(MobileDevicesStore);
    expect(store.enabled()).toBe(false);
    await store.load();
    expect(store.state()?.installed).toBe(true);
    expect(store.ready()).toBe(false);
    current = state({ enabled: true, runtime: { status: 'installing', done: 3, total: 141, error: null } });
    await store.load();
    expect(store.enabled()).toBe(true);
    expect(store.installing()).toBe(true);
    expect(store.ready()).toBe(false);
    current = state({ enabled: true, runtime: { status: 'ready', done: 0, total: 0, error: null } });
    await store.load();
    expect(store.ready()).toBe(true);
  });

  it('lists devices only once the runtime is ready, and forgets them when switched off', async () => {
    const store = TestBed.inject(MobileDevicesStore);
    await store.loadDevices();
    expect(list).not.toHaveBeenCalled();
    current = state({ enabled: true, runtime: { status: 'ready', done: 0, total: 0, error: null } });
    await store.load();
    await store.loadDevices();
    expect(store.devices()).toEqual([device]);
    await store.set({ enabled: false });
    expect(write).toHaveBeenCalledWith({ enabled: false });
    expect(store.devices()).toEqual([]);
    expect(store.busy()).toBe(false);
  });

  it('keeps the last state and says why a request failed', async () => {
    const store = TestBed.inject(MobileDevicesStore);
    await store.load();
    read.mockRejectedValueOnce(new Error('offline'));
    await store.load();
    expect(store.error()).toBe('offline');
    expect(store.state()?.installed).toBe(true);
    write.mockRejectedValueOnce(new Error('not installed'));
    await store.set({ enabled: true });
    expect(store.ownError()).toBe('not installed');
    expect(store.busy()).toBe(false);
  });

  it('is one and the same state for this computer and the environment in view while working locally', async () => {
    const store = TestBed.inject(MobileDevicesStore);
    expect(store.remote).toBe(false);
    await store.set({ enabled: true });
    expect(store.own()).toBe(store.state());
    expect(store.enabled()).toBe(true);
    await store.loadOwn();
    expect(read).toHaveBeenCalledTimes(1);
  });

  describe('in the workbench of a paired instance', () => {
    const own = state({ enabled: true, runtime: { status: 'installing', done: 2, total: 9, error: null } });
    const entry = {
      get: vi.fn(async () => ({ data: own, response: new Response(null, { status: 200 }) })),
      put: vi.fn(async (options: { body: unknown }) => ({
        data: state({ ...own, ...(options.body as object) }),
        response: new Response(null, { status: 200 }),
      })),
    };

    beforeEach(() => {
      entry.get.mockClear();
      entry.put.mockClear();
      TestBed.configureTestingModule({
        providers: [
          { provide: WORKBENCH, useValue: { remote: true, entryId: 'entry', ownerId: 'peer' } },
          { provide: EntryApiClient, useValue: { client: entry } },
        ],
      });
    });

    it('shows the devices of that instance and keeps the settings on this computer', async () => {
      current = state({ enabled: true, runtime: { status: 'ready', done: 0, total: 0, error: null } });
      const store = TestBed.inject(MobileDevicesStore);
      await store.load();
      await store.loadOwn();
      expect(store.ready()).toBe(true);
      expect(store.own()?.runtime.status).toBe('installing');
      expect(store.ownInstalling()).toBe(true);
      await store.set({ shareWithPeers: true });
      expect(entry.put).toHaveBeenCalledWith(expect.objectContaining({ body: { shareWithPeers: true } }));
      expect(write).not.toHaveBeenCalled();
      expect(store.own()?.shareWithPeers).toBe(true);
      expect(store.state()?.shareWithPeers).toBe(false);
    });

    it('has nothing to show, and no error, when that instance does not share its devices', async () => {
      const store = TestBed.inject(MobileDevicesStore);
      read.mockRejectedValueOnce(new Error('This environment does not share its mobile devices.'));
      await store.load();
      expect(store.state()).toBeUndefined();
      expect(store.enabled()).toBe(false);
      expect(store.error()).toBeUndefined();
    });
  });
});
