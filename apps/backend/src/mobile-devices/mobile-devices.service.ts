import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  MobileDevicesCallSchema,
  PLUGIN_CHANNELS,
  type MobileDevice,
  type MobileDeviceBoot,
  type MobileDeviceInput,
  type MobileDeviceScreenshot,
  type MobileDeviceStreamEvent,
  type MobileDevicesCall,
  type MobileDevicesRuntimeState,
  type MobileDevicesState,
  type SetMobileDevices,
} from '@pi-kit/protocol';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { PiPluginService, type PluginReplyShape } from '../pi/pi-plugin.service';
import { PiSessionService } from '../pi/pi-session.service';
import { DeviceControl } from './device-control';
import type { MobileDevicesCallerKind } from './mobile-devices-caller';
import { MobileDevicesPackage, type MobileDevicesHostModule } from './mobile-devices.package';

type Host = InstanceType<MobileDevicesHostModule['MobileDevicesHost']>;
type Runtime = InstanceType<MobileDevicesHostModule['MobileDevicesRuntime']>;
type Viewer = InstanceType<MobileDevicesHostModule['DeviceStreamViewer']>;
type Support = MobileDevicesState['support'];
type HostInput = Parameters<Host['input']>[1][number];
type Postures = ReturnType<Host['postures']>;

interface DeviceViewer {
  viewer: Viewer;
  remote: boolean;
  end: (reason: string) => void;
}

interface HeldDevice {
  control: DeviceControl;
  viewers: Map<string, DeviceViewer>;
  usedAt: number;
}

export interface DeviceWatch {
  viewer: string;
  close(): void;
}

export const MOBILE_DEVICES_MISSING = 'The mobile-devices package is not installed.';
export const MOBILE_DEVICES_OFF = 'Mobile devices are off on this environment.';
export const MOBILE_DEVICES_INSTALLING = 'The device runtime is still being installed. Try again in a moment.';
export const DEVICE_NOT_STARTED = 'The device is not started.';
export const TOO_MANY_VIEWERS = 'This device already has as many viewers as it takes.';
export const MOBILE_DEVICES_CANNOT_HOST =
  'This computer cannot host mobile devices. Open a project of a paired Mac that shares its devices instead.';
export const MOBILE_DEVICES_NOT_SHARED = 'This environment does not share its mobile devices.';

@Injectable()
export class MobileDevicesService implements OnModuleInit, OnModuleDestroy {
  private static readonly NO_SUPPORT: Support = {
    ios: { supported: false, missing: [] },
    android: { supported: false, missing: [] },
  };
  private static readonly SUPPORT_TTL_MS = 60_000;
  private static readonly MAX_VIEWERS = 8;
  private static readonly MAX_LAG_FRAMES = 90;
  private static readonly HINGE_SIDES = { shutBelow: 30, openAbove: 90 };
  private readonly logger = new Logger(MobileDevicesService.name);
  private readonly root: string;
  private readonly held = new Map<string, HeldDevice>();
  private runtimeState: MobileDevicesRuntimeState = { status: 'missing', done: 0, total: 0, error: null };
  private runtime: { module: MobileDevicesHostModule; instance: Runtime } | undefined;
  private support: { at: number; value: Support } | undefined;
  private installing: Promise<void> | undefined;
  private host: Host | undefined;
  private starting: Promise<Host> | undefined;
  private idle: NodeJS.Timeout | undefined;
  private unregister: (() => void) | undefined;
  idleMs = 180_000;
  posturesWaitMs = 3000;
  platform: NodeJS.Platform = process.platform;

  constructor(
    private readonly pkg: MobileDevicesPackage,
    private readonly sessions: PiSessionService,
    private readonly plugins: PiPluginService,
    @Inject(CONFIG) config: BackendConfig,
  ) {
    this.root = join(config.dataDir, 'mobile-devices');
  }

  onModuleInit(): void {
    this.unregister = this.plugins.register([PLUGIN_CHANNELS.mobileDevices], (_threadId, _channel, payload) =>
      this.call(payload),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.unregister?.();
    await this.stopHost();
  }

  async state(): Promise<MobileDevicesState> {
    const mod = await this.pkg.hostModule();
    if (!mod)
      return {
        installed: false,
        enabled: false,
        shareWithPeers: false,
        platform: this.platform,
        runtime: { status: 'missing', done: 0, total: 0, error: null },
        support: MobileDevicesService.NO_SUPPORT,
        running: false,
      };
    const preferences = new mod.MobileDevicesSettings().read();
    if (this.runtimeState.status === 'missing' && (await this.runtimeOf(mod).installed()))
      this.runtimeState = { status: 'ready', done: 0, total: 0, error: null };
    const support = await this.supported(mod);
    return {
      installed: true,
      enabled: preferences.enabled,
      shareWithPeers: preferences.shareWithPeers,
      platform: this.platform,
      runtime: this.runtimeState,
      support,
      running: this.host?.running === true,
    };
  }

  async set(change: SetMobileDevices, reload = true): Promise<MobileDevicesState> {
    const mod = await this.required();
    const settings = new mod.MobileDevicesSettings();
    const before = settings.read();
    if (change.enabled === true && !before.enabled) {
      const support = await this.supported(mod);
      if (!support.ios.supported && !support.android.supported) throw new ConflictException(MOBILE_DEVICES_CANNOT_HOST);
    }
    const after = settings.write(change);
    if (after.enabled) void this.install(mod);
    else await this.stopHost();
    if (before.shareWithPeers && !after.shareWithPeers) this.endRemoteViewers();
    if (before.enabled !== after.enabled) {
      this.logger.log(`Mobile devices are ${after.enabled ? 'on' : 'off'}.`);
      if (reload) await this.sessions.reloadIdleSessions();
    }
    return this.state();
  }

  private async supported(mod: MobileDevicesHostModule): Promise<Support> {
    if (!this.support || Date.now() - this.support.at > MobileDevicesService.SUPPORT_TTL_MS)
      this.support = { at: Date.now(), value: await new mod.MobileDevicesPlatform().support() };
    return this.support.value;
  }

  async enabled(): Promise<boolean> {
    const mod = await this.pkg.hostModule();
    return mod ? new mod.MobileDevicesSettings().read().enabled : false;
  }

  async admit(caller: MobileDevicesCallerKind): Promise<void> {
    const mod = await this.pkg.hostModule();
    const preferences = mod ? new mod.MobileDevicesSettings().read() : { enabled: false, shareWithPeers: false };
    if (!preferences.enabled) throw new NotFoundException(MOBILE_DEVICES_OFF);
    if (caller !== 'owner' && !preferences.shareWithPeers) throw new NotFoundException(MOBILE_DEVICES_NOT_SHARED);
  }

  async list(): Promise<MobileDevice[]> {
    const host = await this.ensureHost();
    const devices = await this.through(() => host.list());
    return devices.map((device) => {
      const held = this.held.get(device.id);
      return { ...device, held: held !== undefined, driver: held?.control.driver ?? null };
    });
  }

  async boot(deviceId: string): Promise<MobileDeviceBoot> {
    const host = await this.ensureHost();
    const boot = await this.through(() => host.boot(deviceId));
    this.hold(deviceId);
    return boot;
  }

  async watch(deviceId: string, write: (event: MobileDeviceStreamEvent) => void, remote = false): Promise<DeviceWatch> {
    const host = await this.ensureHost();
    const stream = await this.through(() => host.watch(deviceId));
    const held = this.hold(deviceId);
    if (held.viewers.size >= MobileDevicesService.MAX_VIEWERS) throw new ConflictException(TOO_MANY_VIEWERS);
    const id = randomUUID();
    let open = true;
    const close = (): void => {
      if (!open) return;
      open = false;
      offDriver();
      offPostures();
      offEnd();
      viewer.close();
      held.viewers.delete(id);
      if (held.viewers.size === 0) held.control.letGo();
      this.touch(deviceId);
    };
    write({ type: 'ready', viewer: id });
    write({ type: 'driver', driver: held.control.driver });
    const offDriver = held.control.onChange((driver) => open && write({ type: 'driver', driver }));
    write({ type: 'postures', ...stream.postures });
    const offPostures = stream.onPostures((postures) => open && write({ type: 'postures', ...postures }));
    const end = (reason: string): void => {
      if (!open) return;
      write({ type: 'end', reason });
      close();
    };
    const offEnd = stream.onEnd(end);
    const viewer = stream.view(
      (frame) =>
        open &&
        write({
          type: 'frame',
          sequence: frame.sequence,
          codec: frame.codec,
          keyframe: frame.keyframe,
          capturedAt: frame.capturedAt,
          data: Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength).toString('base64'),
        }),
      { maxLag: MobileDevicesService.MAX_LAG_FRAMES },
    );
    held.viewers.set(id, { viewer, remote, end });
    return { viewer: id, close };
  }

  acknowledge(deviceId: string, viewer: string, sequence: number): void {
    this.held.get(deviceId)?.viewers.get(viewer)?.viewer.acknowledge(sequence);
  }

  async input(deviceId: string, events: MobileDeviceInput[]): Promise<void> {
    const held = this.held.get(deviceId);
    const host = this.host;
    if (!held || !host?.running) throw new ConflictException(DEVICE_NOT_STARTED);
    const admitted = held.control.admit(this.checked(events));
    this.touch(deviceId);
    if (admitted.length > 0)
      await this.through(() =>
        host.input(
          deviceId,
          admitted.map((event) => this.hostInput(event)),
        ),
      );
  }

  async screenshot(deviceId: string, format: 'png' | 'jpeg' = 'png'): Promise<MobileDeviceScreenshot> {
    const host = await this.ensureHost();
    await this.boot(deviceId);
    const image = await this.through(() => host.screenshot(deviceId, format));
    return { mime: image.mime, data: Buffer.from(image.data).toString('base64') };
  }

  async release(deviceId: string): Promise<void> {
    const held = this.held.get(deviceId);
    if (!held) return;
    this.forget(deviceId);
    const host = this.host;
    if (host?.running) await this.through(() => host.release(deviceId));
  }

  async call(payload: unknown): Promise<PluginReplyShape> {
    const parsed = MobileDevicesCallSchema.safeParse(payload);
    const requestId = (payload as { requestId?: unknown } | null)?.requestId;
    if (!parsed.success)
      return {
        requestId: typeof requestId === 'string' ? requestId : '',
        ok: false,
        code: 'invalid',
        error: `Not a mobile-devices request: ${parsed.error.issues[0]?.message ?? 'invalid'}.`,
      };
    try {
      return { requestId: parsed.data.requestId, ok: true, ...(await this.perform(parsed.data)) };
    } catch (error) {
      return {
        requestId: parsed.data.requestId,
        ok: false,
        code: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async perform(call: MobileDevicesCall): Promise<{ text?: string; image?: { mime: string; data: string } }> {
    switch (call.action) {
      case 'enable':
        return { text: this.describe(await this.set({ enabled: true }, false)) };
      case 'disable':
        return { text: this.describe(await this.set({ enabled: false }, false)) };
      case 'share':
        return { text: this.describe(await this.set({ shareWithPeers: true }, false)) };
      case 'unshare':
        return { text: this.describe(await this.set({ shareWithPeers: false }, false)) };
      case 'status':
        return { text: this.describe(await this.state()) };
      case 'list': {
        const devices = await this.list();
        return {
          text:
            devices.length === 0
              ? 'This computer has no simulator or emulator pi-kit can use.'
              : devices
                  .map(
                    (device) =>
                      `${device.id}  ${device.name}  ${device.platform}${device.osVersion ? ` ${device.osVersion}` : ''}  ${device.status}${device.held ? '  (started here)' : ''}`,
                  )
                  .join('\n'),
        };
      }
      default:
        return this.operate(call, call.action);
    }
  }

  private async operate(
    call: MobileDevicesCall,
    action: 'boot' | 'screenshot' | 'tap' | 'swipe' | 'type' | 'key' | 'button' | 'posture',
  ): Promise<{ text?: string; image?: { mime: string; data: string } }> {
    const deviceId = call.device;
    if (!deviceId) throw new BadRequestException(`\`${action}\` needs \`device\`: an id from \`list\`.`);
    const boot = await this.boot(deviceId);
    const held = this.hold(deviceId);
    const host = await this.ensureHost();
    if (action === 'boot')
      return { text: boot.cold ? 'The device was off and is started now.' : 'The device is running.' };
    if (action === 'screenshot') {
      const image = await held.control.act(() => this.through(() => host.screenshot(deviceId, 'jpeg')));
      return { image: { mime: image.mime, data: Buffer.from(image.data).toString('base64') } };
    }
    if (action === 'posture') {
      const before = await this.postures(host, deviceId);
      const wanted = call.posture;
      const angle = call.angle;
      if ((wanted === undefined && angle === undefined) || before.postures.length === 0)
        return { text: this.folded(before) };
      await held.control.act(() =>
        this.through(() =>
          host.input(deviceId, [
            ...(wanted === undefined ? [] : [{ kind: 'posture' as const, id: wanted }]),
            ...(angle === undefined ? [] : [{ kind: 'hinge' as const, angle }]),
          ]),
        ),
      );
      if (angle !== undefined && this.crosses(before.angle, angle)) await this.settled(host, deviceId);
      this.touch(deviceId);
      return { text: this.folded(host.postures(deviceId)) };
    }
    const events = this.events(call, action);
    await held.control.act(() =>
      this.through(() =>
        host.input(
          deviceId,
          events.map((event) => this.hostInput(event)),
        ),
      ),
    );
    this.touch(deviceId);
    return { text: 'Done.' };
  }

  private async postures(host: Host, deviceId: string): Promise<Postures> {
    const until = Date.now() + this.posturesWaitMs;
    while (host.postures(deviceId).postures.length === 0 && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 100));
    return host.postures(deviceId);
  }

  private crosses(from: number | null, to: number): boolean {
    const { shutBelow, openAbove } = MobileDevicesService.HINGE_SIDES;
    if (from === null) return true;
    return !((from <= shutBelow && to <= shutBelow) || (from >= openAbove && to >= openAbove));
  }

  private async settled(host: Host, deviceId: string): Promise<void> {
    const before = host.postures(deviceId).current;
    const until = Date.now() + this.posturesWaitMs;
    while (host.postures(deviceId).current === before && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 100));
  }

  private folded(state: Postures): string {
    if (state.postures.length === 0) return 'This device does not fold.';
    const now = state.postures.find((posture) => posture.id === state.current);
    return [
      now ? `The device is ${now.label.toLowerCase()} (\`${now.id}\`).` : 'The posture of the device is not known.',
      `Its postures: ${state.postures.map((posture) => `\`${posture.id}\` (${posture.label})`).join(', ')}.`,
      ...(state.angle === null ? [] : [`Its hinge is at ${state.angle} of 180 degrees.`]),
    ].join(' ');
  }

  private events(call: MobileDevicesCall, action: 'tap' | 'swipe' | 'type' | 'key' | 'button'): MobileDeviceInput[] {
    if (action === 'type') {
      if (call.text === undefined) throw new BadRequestException('`type` needs `text`.');
      return [{ kind: 'text', text: call.text }];
    }
    if (action === 'key') {
      if (!call.key) throw new BadRequestException('`key` needs `key`.');
      return [{ kind: 'key', code: call.key, ...(call.modifiers ? { modifiers: call.modifiers } : {}) }];
    }
    if (action === 'button') {
      if (!call.button) throw new BadRequestException('`button` needs `button`.');
      return [{ kind: 'button', name: call.button }];
    }
    const { x, y } = call;
    if (x === undefined || y === undefined) throw new BadRequestException(`\`${action}\` needs \`x\` and \`y\`.`);
    if (action === 'tap')
      return [
        { kind: 'touch', phase: 'start', x, y },
        { kind: 'touch', phase: 'end', x, y, afterMs: 60 },
      ];
    const { toX, toY } = call;
    if (toX === undefined || toY === undefined) throw new BadRequestException('`swipe` needs `toX` and `toY`.');
    const duration = call.durationMs ?? 300;
    const steps = Math.min(120, Math.max(2, Math.round(duration / 16)));
    const afterMs = duration / steps;
    const moves = Array.from({ length: steps - 1 }, (_unused, index): MobileDeviceInput => {
      const progress = (index + 1) / steps;
      return { kind: 'touch', phase: 'move', x: x + (toX - x) * progress, y: y + (toY - y) * progress, afterMs };
    });
    return [
      { kind: 'touch', phase: 'start', x, y },
      ...moves,
      { kind: 'touch', phase: 'end', x: toX, y: toY, afterMs },
    ];
  }

  private hostInput(event: MobileDeviceInput): HostInput {
    if (event.kind !== 'touch') return event;
    if (event.phase === 'cancel') return { kind: 'touch', phase: 'cancel' };
    return {
      kind: 'touch',
      phase: event.phase,
      x: event.x ?? 0,
      y: event.y ?? 0,
      ...(event.afterMs === undefined ? {} : { afterMs: event.afterMs }),
    };
  }

  private checked(events: MobileDeviceInput[]): MobileDeviceInput[] {
    for (const event of events) {
      if (event.kind === 'touch' && event.phase !== 'cancel' && (event.x === undefined || event.y === undefined))
        throw new BadRequestException('A touch needs x and y.');
    }
    return events;
  }

  private describe(state: MobileDevicesState): string {
    if (!state.installed) return MOBILE_DEVICES_MISSING;
    if (!state.enabled) return 'Mobile devices are off.';
    const runtime =
      state.runtime.status === 'installing'
        ? `installing${state.runtime.total > 0 ? ` (${state.runtime.done}/${state.runtime.total})` : ''}`
        : state.runtime.status === 'failed'
          ? `failed (${state.runtime.error ?? 'unknown'})`
          : state.runtime.status;
    const [ios, android] = [state.support.ios, state.support.android].map((support) =>
      support.supported ? 'available' : `needs ${support.missing.join(', ') || 'a supported system'}`,
    );
    return [
      'Mobile devices are on.',
      `Device runtime: ${runtime}.`,
      `iOS: ${ios}; Android: ${android}.`,
      `Shared with paired devices and instances: ${state.shareWithPeers ? 'yes' : 'no'}.`,
    ].join(' ');
  }

  private async required(): Promise<MobileDevicesHostModule> {
    const mod = await this.pkg.hostModule();
    if (!mod) throw new NotFoundException(MOBILE_DEVICES_MISSING);
    return mod;
  }

  private runtimeOf(mod: MobileDevicesHostModule): Runtime {
    if (this.runtime?.module !== mod)
      this.runtime = { module: mod, instance: new mod.MobileDevicesRuntime({ root: join(this.root, 'runtime') }) };
    return this.runtime.instance;
  }

  private install(mod: MobileDevicesHostModule): Promise<void> {
    if (this.runtimeState.status === 'ready') return Promise.resolve();
    this.installing ??= (async () => {
      const runtime = this.runtimeOf(mod);
      if (await runtime.installed()) {
        this.runtimeState = { status: 'ready', done: 0, total: 0, error: null };
        return;
      }
      this.runtimeState = { status: 'installing', done: 0, total: 0, error: null };
      try {
        await runtime.install((step) => {
          this.runtimeState = { status: 'installing', done: step.done, total: step.total, error: null };
        });
        this.runtimeState = { status: 'ready', done: 0, total: 0, error: null };
        this.logger.log('The device runtime is installed.');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.runtimeState = { status: 'failed', done: 0, total: 0, error: message };
        this.logger.warn(`The device runtime could not be installed: ${message}`);
      }
    })().finally(() => {
      this.installing = undefined;
    });
    return this.installing;
  }

  private async ensureHost(): Promise<Host> {
    const mod = await this.required();
    if (!new mod.MobileDevicesSettings().read().enabled) throw new NotFoundException(MOBILE_DEVICES_OFF);
    if (this.host?.running) return this.host;
    const runtime = this.runtimeOf(mod);
    if (!(await runtime.installed())) {
      void this.install(mod);
      throw new ServiceUnavailableException(MOBILE_DEVICES_INSTALLING);
    }
    this.runtimeState = { status: 'ready', done: 0, total: 0, error: null };
    this.starting ??= (async () => {
      const host = new mod.MobileDevicesHost({
        runtime: await runtime.directory(),
        dataDir: join(this.root, 'host'),
        log: (line) => this.logger.debug(line),
      });
      host.onExit((reason) => this.exited(host, reason));
      await this.through(() => host.start());
      this.host = host;
      this.touch();
      return host;
    })().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async stopHost(): Promise<void> {
    clearTimeout(this.idle);
    this.idle = undefined;
    await this.starting?.catch(() => undefined);
    const host = this.host;
    this.host = undefined;
    for (const deviceId of [...this.held.keys()]) this.forget(deviceId);
    await host?.stop().catch((error: unknown) => {
      this.logger.warn(
        `The device host did not stop cleanly: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  private exited(host: Host, reason: string): void {
    if (this.host !== host) return;
    this.host = undefined;
    for (const deviceId of [...this.held.keys()]) this.forget(deviceId);
    this.logger.warn(reason);
  }

  private hold(deviceId: string): HeldDevice {
    let held = this.held.get(deviceId);
    if (!held) {
      held = { control: new DeviceControl(), viewers: new Map(), usedAt: Date.now() };
      this.held.set(deviceId, held);
    }
    this.touch(deviceId);
    return held;
  }

  private forget(deviceId: string): void {
    const held = this.held.get(deviceId);
    if (!held) return;
    this.held.delete(deviceId);
    for (const entry of held.viewers.values()) entry.viewer.close();
    held.viewers.clear();
    held.control.dispose();
  }

  private endRemoteViewers(): void {
    for (const held of this.held.values())
      for (const entry of [...held.viewers.values()]) if (entry.remote) entry.end(MOBILE_DEVICES_NOT_SHARED);
  }

  private touch(deviceId?: string): void {
    const held = deviceId ? this.held.get(deviceId) : undefined;
    if (held) held.usedAt = Date.now();
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.sweep(), this.idleMs);
    this.idle.unref();
  }

  private async sweep(): Promise<void> {
    const now = Date.now();
    for (const [deviceId, held] of [...this.held]) {
      if (held.viewers.size > 0 || held.control.driver !== null || now - held.usedAt < this.idleMs) continue;
      await this.release(deviceId).catch((error: unknown) => {
        this.logger.warn(`Could not release ${deviceId}: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    if (this.held.size === 0) await this.stopHost();
    else this.touch();
  }

  private async through<Result>(work: () => Promise<Result>): Promise<Result> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const code =
        (error as { name?: string; code?: string } | null)?.name === 'MobileDevicesError'
          ? (error as { code?: string }).code
          : undefined;
      if (code === 'not-found') throw new NotFoundException(message);
      if (code === 'invalid') throw new BadRequestException(message);
      if (code === 'refused') throw new ConflictException(message);
      if (code === 'timeout') throw new GatewayTimeoutException(message);
      if (code === 'unavailable') throw new ServiceUnavailableException(message);
      throw new BadGatewayException(message);
    }
  }
}
