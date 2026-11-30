import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  PLUGIN_CHANNELS,
  type MobileDeviceBezel,
  type MobileDevicePostures,
  type MobileDeviceStreamEvent,
} from '@pi-kit/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackendConfig } from '../app/config';
import type { PiPluginService, PluginHost } from '../pi/pi-plugin.service';
import type { PiSessionService } from '../pi/pi-session.service';
import type { MobileDevicesHostModule, MobileDevicesPackage } from './mobile-devices.package';
import { MobileDevicesService } from './mobile-devices.service';
import { MobileDevicesTool } from './mobile-devices-tool';

interface Frame {
  deviceId: string;
  sequence: number;
  codec: 'h264';
  keyframe: boolean;
  capturedAt: number;
  data: Uint8Array;
}

class FakeViewer {
  acknowledged = 0;
  closed = false;

  constructor(
    readonly sink: (frame: Frame) => void,
    readonly maxLag: number | undefined,
  ) {}

  acknowledge(sequence: number): void {
    this.acknowledged = sequence;
  }

  close(): void {
    this.closed = true;
  }
}

class FakeStream {
  readonly viewers: FakeViewer[] = [];
  postures: MobileDevicePostures = { postures: [], current: null, rotation: 0, angle: null };
  private readonly ends = new Set<(reason: string) => void>();
  private readonly postured = new Set<(postures: MobileDevicePostures) => void>();
  bezel: MobileDeviceBezel | undefined;
  private readonly framed = new Set<(bezel: MobileDeviceBezel) => void>();

  onBezel(listener: (bezel: MobileDeviceBezel) => void): () => void {
    this.framed.add(listener);
    return () => this.framed.delete(listener);
  }

  frame(bezel: MobileDeviceBezel): void {
    this.bezel = bezel;
    for (const listener of [...this.framed]) listener(bezel);
  }

  onPostures(listener: (postures: MobileDevicePostures) => void): () => void {
    this.postured.add(listener);
    return () => this.postured.delete(listener);
  }

  fold(current: string, angle: number | null = null): void {
    this.postures = {
      postures: [
        { id: 'closed', label: 'Folded' },
        { id: 'open', label: 'Unfolded' },
      ],
      current,
      rotation: current === 'open' ? 90 : 0,
      angle,
    };
    for (const listener of [...this.postured]) listener(this.postures);
  }

  view(sink: (frame: Frame) => void, options?: { maxLag?: number }): FakeViewer {
    const viewer = new FakeViewer(sink, options?.maxLag);
    this.viewers.push(viewer);
    return viewer;
  }

  onEnd(listener: (reason: string) => void): () => void {
    this.ends.add(listener);
    return () => this.ends.delete(listener);
  }

  push(sequence: number, keyframe: boolean): void {
    const frame: Frame = {
      deviceId: 'A',
      sequence,
      codec: 'h264',
      keyframe,
      capturedAt: 1000 + sequence,
      data: Uint8Array.from([sequence, 2, 3]),
    };
    for (const viewer of this.viewers) if (!viewer.closed) viewer.sink(frame);
  }

  end(reason: string): void {
    for (const listener of [...this.ends]) listener(reason);
  }
}

class DeviceError extends Error {
  override name = 'MobileDevicesError';

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

class World {
  preferences = { enabled: false, shareWithPeers: false };
  runtimeInstalled = false;
  installFailure: string | undefined;
  installs = 0;
  hosts: FakeHost[] = [];
  readonly reload = vi.fn(async () => 1);
  registered: { channels: readonly string[]; host: PluginHost } | undefined;
  unregistered = false;
  tool!: MobileDevicesTool;
  installed = true;
  support = {
    ios: { supported: true, missing: [] as string[] },
    android: { supported: false, missing: ['android-sdk'] },
  };

  static module(world: World): MobileDevicesHostModule {
    return {
      MobileDevicesSettings: class {
        read() {
          return { ...world.preferences };
        }
        write(change: Partial<typeof world.preferences>) {
          const merged = { ...world.preferences, ...change };
          world.preferences = { enabled: merged.enabled, shareWithPeers: merged.enabled && merged.shareWithPeers };
          return { ...world.preferences };
        }
      },
      MobileDevicesRuntime: class {
        async installed() {
          return world.runtimeInstalled;
        }
        async directory() {
          return '/data/mobile-devices/runtime/1';
        }
        async install(onProgress?: (step: { done: number; total: number; package: string }) => void) {
          world.installs += 1;
          onProgress?.({ done: 1, total: 2, package: 'relay' });
          if (world.installFailure) throw new Error(world.installFailure);
          world.runtimeInstalled = true;
        }
      },
      MobileDevicesPlatform: class {
        async support() {
          return world.support;
        }
      },
      MobileDevicesHost: class extends FakeHost {
        constructor(options: { runtime: string; dataDir: string }) {
          super(options);
          world.hosts.push(this);
        }
      },
    } as unknown as MobileDevicesHostModule;
  }

  service(): MobileDevicesService {
    const pkg = {
      hostModule: async () => (this.installed ? this.cached : undefined),
    } as unknown as MobileDevicesPackage;
    const sessions = { reloadIdleSessions: this.reload } as unknown as PiSessionService;
    const plugins = {
      register: (channels: readonly string[], host: PluginHost) => {
        this.registered = { channels, host };
        return () => {
          this.unregistered = true;
        };
      },
    } as unknown as PiPluginService;
    const service = new MobileDevicesService(pkg, sessions, { dataDir: '/data' } as BackendConfig);
    service.platform = 'darwin';
    this.tool = new MobileDevicesTool(service, plugins);
    return service;
  }

  private readonly cached = World.module(this);

  get host(): FakeHost {
    return this.hosts.at(-1) as FakeHost;
  }
}

class FakeHost {
  running = false;
  readonly calls: string[] = [];
  readonly streams = new Map<string, FakeStream>();
  private exit: ((reason: string) => void) | undefined;

  constructor(readonly options: { runtime: string; dataDir: string }) {}

  async start(): Promise<void> {
    this.running = true;
    this.calls.push('start');
  }

  async stop(): Promise<void> {
    this.running = false;
    this.calls.push('stop');
  }

  onExit(listener: (reason: string) => void): () => void {
    this.exit = listener;
    return () => undefined;
  }

  crash(reason: string): void {
    this.running = false;
    this.exit?.(reason);
  }

  async list() {
    return [
      { id: 'A', name: 'iPhone 17', platform: 'ios', status: 'shutdown', osVersion: 'iOS 27.0' },
      { id: 'B', name: 'Pixel 9', platform: 'android', status: 'booted' },
    ];
  }

  async boot(deviceId: string) {
    this.calls.push(`boot ${deviceId}`);
    if (deviceId === 'missing') throw new DeviceError('not-found', 'No device has the id missing.');
    if (deviceId === 'broken') throw new DeviceError('failed', 'boot failed');
    return { cold: deviceId === 'A' };
  }

  async watch(deviceId: string) {
    await this.boot(deviceId);
    let stream = this.streams.get(deviceId);
    if (!stream) {
      stream = new FakeStream();
      this.streams.set(deviceId, stream);
    }
    return stream;
  }

  async input(deviceId: string, events: unknown[]) {
    const first = events[0] as { kind?: string; text?: string; id?: string };
    if (first.text === 'refuse') throw new DeviceError('refused', 'input channel not ready');
    if (first.kind === 'posture' && first.id === 'flat')
      throw new DeviceError('invalid', 'This device has no posture flat. It has closed, open.');
    this.calls.push(`input ${deviceId} ${JSON.stringify(events)}`);
    if (first.kind === 'posture' && first.id) this.streams.get(deviceId)?.fold(first.id);
    if (first.kind === 'hinge') this.streams.get(deviceId)?.fold('open', (first as { angle?: number }).angle ?? null);
  }

  async launchApp(deviceId: string, app: string) {
    this.calls.push(`launch ${deviceId} ${app}`);
  }

  async elements(deviceId: string) {
    this.calls.push(`elements ${deviceId}`);
    const element = { enabled: true, focused: false, checked: false, x: 0.04, y: 0.4, width: 0.92, height: 0.06 };
    return [
      { ...element, role: 'button', label: 'General' },
      { ...element, role: 'input', label: '', placeholder: 'Search', y: 0.1, focused: true },
      { ...element, role: 'button', label: 'Erase', y: 0.8, enabled: false },
      { ...element, role: 'switch', label: 'Reduce Motion', x: 0.1, y: 0.6, width: 0.5, checked: true },
      { ...element, role: 'other', label: '' },
    ];
  }

  postures(deviceId: string): MobileDevicePostures {
    return this.streams.get(deviceId)?.postures ?? { postures: [], current: null, rotation: 0, angle: null };
  }

  async screenshot(deviceId: string, format: string) {
    this.calls.push(`screenshot ${deviceId} ${format}`);
    return { mime: format === 'jpeg' ? 'image/jpeg' : 'image/png', data: Uint8Array.from([1, 2, 3]) };
  }

  async release(deviceId: string) {
    this.calls.push(`release ${deviceId}`);
  }
}

describe('Mobile devices', () => {
  afterEach(() => vi.useRealTimers());

  async function on() {
    const world = new World();
    world.runtimeInstalled = true;
    world.preferences = { enabled: true, shareWithPeers: false };
    const service = world.service();
    return { world, service };
  }

  it('says when pi has no package, and refuses to switch it on', async () => {
    const world = new World();
    world.installed = false;
    const service = world.service();
    expect(await service.state()).toMatchObject({ installed: false, enabled: false, running: false });
    expect(await service.enabled()).toBe(false);
    await expect(service.set({ enabled: true })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('is off until switched on; on downloads the runtime and reloads the idle sessions', async () => {
    const world = new World();
    const service = world.service();
    expect(await service.state()).toMatchObject({
      installed: true,
      enabled: false,
      platform: 'darwin',
      runtime: { status: 'missing' },
      support: { ios: { supported: true }, android: { supported: false, missing: ['android-sdk'] } },
    });
    await expect(service.list()).rejects.toBeInstanceOf(NotFoundException);
    const state = await service.set({ enabled: true });
    expect(state.enabled).toBe(true);
    await vi.waitFor(async () => expect((await service.state()).runtime.status).toBe('ready'));
    expect(world.installs).toBe(1);
    expect(world.reload).toHaveBeenCalledTimes(1);
    await service.set({ shareWithPeers: true });
    expect(world.preferences).toEqual({ enabled: true, shareWithPeers: true });
    expect(world.reload).toHaveBeenCalledTimes(1);
  });

  it('refuses to switch on where nothing can be hosted, and downloads nothing', async () => {
    const world = new World();
    world.support = {
      ios: { supported: false, missing: ['mac'] },
      android: { supported: false, missing: ['verified-system'] },
    };
    const service = world.service();
    await expect(service.set({ enabled: true })).rejects.toMatchObject({
      status: 409,
      message:
        'This computer cannot host mobile devices. Open a project of a paired Mac that shares its devices instead.',
    });
    expect(world.preferences.enabled).toBe(false);
    expect(world.installs).toBe(0);
    expect(world.reload).not.toHaveBeenCalled();
    expect(await world.tool.call({ requestId: 'r', action: 'enable' })).toMatchObject({ ok: false });
  });

  it('answers 503 while the runtime is not there yet, and says why an install failed', async () => {
    const world = new World();
    world.preferences = { enabled: true, shareWithPeers: false };
    world.installFailure = 'relay does not match its pinned integrity.';
    const service = world.service();
    await expect(service.list()).rejects.toBeInstanceOf(ServiceUnavailableException);
    await vi.waitFor(async () =>
      expect((await service.state()).runtime).toEqual({
        status: 'failed',
        done: 0,
        total: 0,
        error: 'relay does not match its pinned integrity.',
      }),
    );
    expect(world.hosts).toHaveLength(0);
  });

  it('starts the host with the first use, lists devices and holds the one it boots', async () => {
    const { world, service } = await on();
    expect((await service.state()).running).toBe(false);
    expect(await service.list()).toEqual([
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
    ]);
    expect(world.host.options).toEqual({
      runtime: '/data/mobile-devices/runtime/1',
      dataDir: '/data/mobile-devices/host',
      log: expect.any(Function),
    });
    expect(await service.boot('A')).toEqual({ cold: true });
    expect((await service.list())[0]).toMatchObject({ id: 'A', held: true });
    expect((await service.state()).running).toBe(true);
    expect(world.hosts).toHaveLength(1);
    await expect(service.boot('missing')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.boot('broken')).rejects.toMatchObject({ status: 502, message: 'boot failed' });
  });

  it('streams a device to a viewer and takes its acknowledgements', async () => {
    const { world, service } = await on();
    const lines: MobileDeviceStreamEvent[] = [];
    const watch = await service.watch('A', (event) => lines.push(event));
    const stream = world.host.streams.get('A') as FakeStream;
    stream.push(1, true);
    expect(lines).toEqual([
      { type: 'ready', viewer: watch.id },
      { type: 'driver', driver: null },
      { type: 'postures', postures: [], current: null, rotation: 0, angle: null },
      { type: 'frame', sequence: 1, codec: 'h264', keyframe: true, capturedAt: 1001, data: 'AQID' },
    ]);
    expect(stream.viewers[0]?.maxLag).toBe(90);
    service.acknowledge('A', watch.id, 1);
    service.acknowledge('A', 'someone-else', 9);
    expect(stream.viewers[0]?.acknowledged).toBe(1);
    await service.input('A', [{ kind: 'touch', phase: 'start', x: 0.5, y: 0.5 }]);
    expect(lines.at(-1)).toEqual({ type: 'driver', driver: 'person' });
    watch.close();
    watch.close();
    expect(stream.viewers[0]?.closed).toBe(true);
    stream.push(2, false);
    expect(lines).toHaveLength(5);
    expect((await service.list())[0]).toMatchObject({ held: true, driver: null });
  });

  it('tells a viewer when its device is gone, and takes only so many viewers', async () => {
    const { world, service } = await on();
    const lines: MobileDeviceStreamEvent[] = [];
    await service.watch('A', (event) => lines.push(event));
    (world.host.streams.get('A') as FakeStream).end('released');
    expect(lines.at(-1)).toEqual({ type: 'end', reason: 'released' });
    for (let index = 0; index < 8; index += 1) await service.watch('B', () => undefined);
    await expect(service.watch('B', () => undefined)).rejects.toBeInstanceOf(ConflictException);
  });

  it('ends the streams of paired devices and instances when sharing is switched off, and keeps the owner’s', async () => {
    const { world, service } = await on();
    await service.set({ shareWithPeers: true });
    const owner: MobileDeviceStreamEvent[] = [];
    const peer: MobileDeviceStreamEvent[] = [];
    await service.watch('A', (event) => owner.push(event));
    await service.watch('A', (event) => peer.push(event), true);
    const stream = world.host.streams.get('A') as FakeStream;
    await service.set({ shareWithPeers: false });
    expect(peer.at(-1)).toEqual({ type: 'end', reason: 'This environment does not share its mobile devices.' });
    expect(owner.some((event) => event.type === 'end')).toBe(false);
    expect(stream.viewers.map((viewer) => viewer.closed)).toEqual([false, true]);
    stream.push(1, true);
    expect(owner.at(-1)).toMatchObject({ type: 'frame', sequence: 1 });
    expect(peer.some((event) => event.type === 'frame')).toBe(false);
  });

  it('sends a person’s input, drops it while pi acts, and refuses input for a device that is not started', async () => {
    const { world, service } = await on();
    await expect(service.input('A', [{ kind: 'button', name: 'home' }])).rejects.toBeInstanceOf(ConflictException);
    await service.boot('A');
    await service.input('A', [
      { kind: 'touch', phase: 'start', x: 0.1, y: 0.2 },
      { kind: 'touch', phase: 'cancel' },
    ]);
    expect(world.host.calls.at(-1)).toBe(
      'input A [{"kind":"touch","phase":"start","x":0.1,"y":0.2},{"kind":"touch","phase":"cancel"}]',
    );
    await expect(service.input('A', [{ kind: 'touch', phase: 'move' }])).rejects.toMatchObject({ status: 400 });
    await expect(service.input('A', [{ kind: 'text', text: 'refuse' }])).rejects.toMatchObject({
      status: 409,
      message: 'input channel not ready',
    });
    expect(await world.tool.call({ requestId: 'r1', action: 'button', device: 'A', button: 'home' })).toEqual({
      requestId: 'r1',
      ok: true,
      text: 'Done.',
    });
    const before = world.host.calls.length;
    await service.input('A', [{ kind: 'button', name: 'lock' }]);
    expect(world.host.calls).toHaveLength(before);
  });

  it('serves the tool: list, boot, a screenshot as JPEG, a tap and a paced swipe', async () => {
    const { world } = await on();
    expect(await world.tool.call({ requestId: 'r1', action: 'list' })).toEqual({
      requestId: 'r1',
      ok: true,
      text: 'A  iPhone 17  ios iOS 27.0  shutdown\nB  Pixel 9  android  booted',
    });
    expect(await world.tool.call({ requestId: 'r2', action: 'boot', device: 'A' })).toMatchObject({
      ok: true,
      text: 'The device was off and is started now.',
    });
    expect(await world.tool.call({ requestId: 'r3', action: 'screenshot', device: 'A' })).toEqual({
      requestId: 'r3',
      ok: true,
      image: { mime: 'image/jpeg', data: 'AQID' },
    });
    expect(world.host.calls).toContain('screenshot A jpeg');
    await world.tool.call({ requestId: 'r4', action: 'tap', device: 'A', x: 0.5, y: 0.25 });
    expect(world.host.calls.at(-1)).toBe(
      'input A [{"kind":"touch","phase":"start","x":0.5,"y":0.25},{"kind":"touch","phase":"end","x":0.5,"y":0.25,"afterMs":60}]',
    );
    await world.tool.call({
      requestId: 'r5',
      action: 'swipe',
      device: 'A',
      x: 0,
      y: 0,
      toX: 1,
      toY: 0.5,
      durationMs: 64,
    });
    const swipe = JSON.parse((world.host.calls.at(-1) as string).slice('input A '.length)) as {
      phase: string;
      x: number;
      y: number;
      afterMs?: number;
    }[];
    expect(swipe.map((event) => event.phase)).toEqual(['start', 'move', 'move', 'move', 'end']);
    expect(swipe.at(-1)).toEqual({ kind: 'touch', phase: 'end', x: 1, y: 0.5, afterMs: 16 });
    expect(swipe[2]).toMatchObject({ x: 0.5, y: 0.25, afterMs: 16 });
    expect(await world.tool.call({ requestId: 'r6', action: 'tap', device: 'A' })).toEqual({
      requestId: 'r6',
      ok: false,
      code: 'failed',
      error: '`tap` needs `x` and `y`.',
    });
    expect(await world.tool.call({ requestId: 'r7', action: 'type' })).toMatchObject({
      ok: false,
      error: '`type` needs `device`: an id from `list`.',
    });
    expect(await world.tool.call({ requestId: 'r8', action: 'fly' })).toMatchObject({
      requestId: 'r8',
      ok: false,
      code: 'invalid',
    });
    expect(await world.tool.call(null)).toMatchObject({ requestId: '', ok: false, code: 'invalid' });
  });

  it('hands viewers the body of the device, also the ones who come later', async () => {
    const { world, service } = await on();
    const lines: MobileDeviceStreamEvent[] = [];
    await service.watch('A', (event) => lines.push(event));
    const stream = world.host.streams.get('A') as FakeStream;
    expect(lines.some((event) => event.type === 'bezel')).toBe(false);
    const bezel: MobileDeviceBezel = {
      image: 'iVBORw0KGgoBODY',
      width: 1040,
      height: 1424,
      screen: { x: 52, y: 40, width: 932, height: 1356 },
      radii: [16, 118, 118, 16],
      basis: 1856,
    };
    stream.frame(bezel);
    expect(lines.at(-1)).toEqual({ type: 'bezel', ...bezel });
    const late: MobileDeviceStreamEvent[] = [];
    await service.watch('A', (event) => late.push(event));
    expect(late.map((event) => event.type)).toEqual(['ready', 'driver', 'bezel', 'postures']);
    expect(late[2]).toEqual({ type: 'bezel', ...bezel });
  });

  it('tells viewers how a device is folded, and folds it for a person and for the tool', async () => {
    const { world, service } = await on();
    world.tool.posturesWaitMs = 0;
    const lines: MobileDeviceStreamEvent[] = [];
    const watch = await service.watch('A', (event) => lines.push(event));
    const stream = world.host.streams.get('A') as FakeStream;
    expect(await world.tool.call({ requestId: 'p1', action: 'posture', device: 'A' })).toMatchObject({
      ok: true,
      text: 'This device does not fold.',
    });
    stream.fold('open');
    const postures = [
      { id: 'closed', label: 'Folded' },
      { id: 'open', label: 'Unfolded' },
    ];
    expect(lines.at(-1)).toEqual({ type: 'postures', postures, current: 'open', rotation: 90, angle: null });
    const late: MobileDeviceStreamEvent[] = [];
    await service.watch('A', (event) => late.push(event));
    expect(late[2]).toEqual({ type: 'postures', postures, current: 'open', rotation: 90, angle: null });

    await service.input('A', [{ kind: 'posture', id: 'closed' }]);
    expect(world.host.calls.at(-1)).toBe('input A [{"kind":"posture","id":"closed"}]');
    expect(lines.at(-1)).toEqual({ type: 'postures', postures, current: 'closed', rotation: 0, angle: null });

    expect(await world.tool.call({ requestId: 'p2', action: 'posture', device: 'A' })).toMatchObject({
      ok: true,
      text: 'The device is folded (`closed`). Its postures: `closed` (Folded), `open` (Unfolded).',
    });
    expect(await world.tool.call({ requestId: 'p3', action: 'posture', device: 'A', posture: 'open' })).toMatchObject({
      ok: true,
      text: 'The device is unfolded (`open`). Its postures: `closed` (Folded), `open` (Unfolded).',
    });
    expect(await world.tool.call({ requestId: 'p4', action: 'posture', device: 'A', posture: 'flat' })).toMatchObject({
      ok: false,
      error: 'This device has no posture flat. It has closed, open.',
    });
    stream.fold('open', 180);
    expect(await world.tool.call({ requestId: 'p5', action: 'posture', device: 'A', angle: 130 })).toMatchObject({
      ok: true,
      text: 'The device is unfolded (`open`). Its postures: `closed` (Folded), `open` (Unfolded). Its hinge is at 130 of 180 degrees.',
    });
    expect(world.host.calls.at(-1)).toBe('input A [{"kind":"hinge","angle":130}]');
    watch.close();
    const seen = lines.length;
    stream.fold('closed');
    expect(lines).toHaveLength(seen);
  });

  it('launches an app and lists what is on its screen with the centre of each element', async () => {
    const { world } = await on();
    expect(await world.tool.call({ requestId: 'e1', action: 'launch', device: 'A' })).toMatchObject({
      ok: false,
      error: '`launch` needs `app`: the bundle id or package name of an installed app.',
    });
    expect(
      await world.tool.call({ requestId: 'e2', action: 'launch', device: 'A', app: 'com.apple.Preferences' }),
    ).toMatchObject({ ok: true, text: 'Launched com.apple.Preferences.' });
    expect(world.host.calls.at(-1)).toBe('launch A com.apple.Preferences');
    expect(await world.tool.call({ requestId: 'e3', action: 'elements', device: 'A' })).toMatchObject({
      ok: true,
      text: [
        '4 elements; each line is role, name and the point to tap (x,y).',
        'button "General" 0.500,0.430',
        'input "Search" 0.500,0.130 focused',
        'button "Erase" 0.500,0.830 disabled',
        'switch "Reduce Motion" 0.560,0.630 on',
      ].join('\n'),
    });
  });

  it('waits for the runtime when the tool switches mobile devices on', async () => {
    const world = new World();
    world.service();
    const reply = await world.tool.call({ requestId: 'w1', action: 'enable', wait: true });
    expect(reply).toMatchObject({ ok: true });
    expect(reply['text']).toContain('Device runtime: ready.');
    expect(world.installs).toBe(1);
  });

  it('switches on and off from the command without reloading the session that asked', async () => {
    const world = new World();
    world.runtimeInstalled = true;
    const service = world.service();
    const reply = await world.tool.call({ requestId: 'r1', action: 'enable' });
    expect(reply).toMatchObject({ ok: true });
    expect(reply['text']).toBe(
      'Mobile devices are on. Device runtime: ready. iOS: available; Android: needs android-sdk. Shared with paired devices and instances: no.',
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(world.reload).not.toHaveBeenCalled();
    expect((await world.tool.call({ requestId: 'r2', action: 'share' }))['text']).toContain(
      'Shared with paired devices and instances: yes.',
    );
    await service.boot('A');
    expect(await world.tool.call({ requestId: 'r3', action: 'disable' })).toMatchObject({
      ok: true,
      text: 'Mobile devices are off.',
    });
    expect(world.host.calls.at(-1)).toBe('stop');
    expect(world.preferences).toEqual({ enabled: false, shareWithPeers: false });
    expect(await world.tool.call({ requestId: 'r4', action: 'list' })).toMatchObject({
      ok: false,
      error: 'Mobile devices are off on this environment.',
    });
  });

  it('lets go of a device nobody uses and stops the host when none is left', async () => {
    vi.useFakeTimers();
    const { world, service } = await on();
    service.idleMs = 1000;
    const watch = await service.watch('A', () => undefined);
    await vi.advanceTimersByTimeAsync(1500);
    expect(world.host.calls).not.toContain('release A');
    watch.close();
    await vi.advanceTimersByTimeAsync(1100);
    expect(world.host.calls.slice(-2)).toEqual(['release A', 'stop']);
    expect((await service.state()).running).toBe(false);
    await service.boot('B');
    expect(world.hosts).toHaveLength(2);
  });

  it('forgets its devices when the host stops by itself', async () => {
    const { world, service } = await on();
    const lines: MobileDeviceStreamEvent[] = [];
    await service.watch('A', (event) => lines.push(event));
    world.host.crash('The device host stopped (1).');
    expect((await service.state()).running).toBe(false);
    await expect(service.input('A', [{ kind: 'button', name: 'home' }])).rejects.toBeInstanceOf(ConflictException);
    expect((world.host.streams.get('A') as FakeStream).viewers[0]?.closed).toBe(true);
  });

  it('answers on the plugin channel while the module lives, and stops the host with it', async () => {
    const { world, service } = await on();
    world.tool.onModuleInit();
    expect(world.registered?.channels).toEqual([PLUGIN_CHANNELS.mobileDevices]);
    expect(
      await world.registered?.host('thread', PLUGIN_CHANNELS.mobileDevices, { requestId: 'r', action: 'status' }),
    ).toMatchObject({
      requestId: 'r',
      ok: true,
    });
    await service.boot('A');
    world.tool.onModuleDestroy();
    await service.onModuleDestroy();
    expect(world.unregistered).toBe(true);
    expect(world.host.calls.at(-1)).toBe('stop');
  });
});
