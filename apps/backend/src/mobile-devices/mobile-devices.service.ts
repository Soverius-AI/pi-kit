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
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  type MobileDevice,
  type MobileDeviceBoot,
  type MobileDeviceInput,
  type MobileDeviceScreenshot,
  type MobileDeviceStreamEvent,
  type MobileDevicesRuntimeState,
  type MobileDevicesState,
  type SetMobileDevices,
} from '@pi-kit/protocol';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { PiSessionService } from '../pi/pi-session.service';
import { DeviceControl } from './device-control';
import { DeviceViewer } from './device-viewer';
import type { MobileDevicesCallerKind } from './mobile-devices-caller';
import { MobileDevicesPackage, type MobileDevicesHostModule } from './mobile-devices.package';

export type MobileDevicesHost = InstanceType<MobileDevicesHostModule['MobileDevicesHost']>;
type Runtime = InstanceType<MobileDevicesHostModule['MobileDevicesRuntime']>;
type Support = MobileDevicesState['support'];
type HostInput = Parameters<MobileDevicesHost['input']>[1][number];
export type MobileDevicePostureState = ReturnType<MobileDevicesHost['postures']>;

interface HeldDevice {
  control: DeviceControl;
  viewers: Map<string, DeviceViewer>;
  usedAt: number;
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
export class MobileDevicesService implements OnModuleDestroy {
  private static readonly NO_SUPPORT: Support = {
    ios: { supported: false, missing: [] },
    android: { supported: false, missing: [] },
  };
  private static readonly SUPPORT_TTL_MS = 60_000;
  private static readonly MAX_VIEWERS = 8;
  private static readonly MAX_LAG_FRAMES = 90;
  private static readonly NO_POSTURES: MobileDevicePostureState = {
    postures: [],
    current: null,
    rotation: 0,
    angle: null,
  };
  private readonly logger = new Logger(MobileDevicesService.name);
  private readonly root: string;
  private readonly held = new Map<string, HeldDevice>();
  private runtimeState: MobileDevicesRuntimeState = { status: 'missing', done: 0, total: 0, error: null };
  private runtime: { module: MobileDevicesHostModule; instance: Runtime } | undefined;
  private support: { at: number; value: Support } | undefined;
  private installing: Promise<void> | undefined;
  private host: MobileDevicesHost | undefined;
  private starting: Promise<MobileDevicesHost> | undefined;
  private idle: NodeJS.Timeout | undefined;
  idleMs = 180_000;
  platform: NodeJS.Platform = process.platform;

  constructor(
    private readonly pkg: MobileDevicesPackage,
    private readonly sessions: PiSessionService,
    @Inject(CONFIG) config: BackendConfig,
  ) {
    this.root = join(config.dataDir, 'mobile-devices');
  }

  async onModuleDestroy(): Promise<void> {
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

  async whenInstalled(): Promise<MobileDevicesState> {
    await this.installing;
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

  async watch(
    deviceId: string,
    write: (event: MobileDeviceStreamEvent) => void,
    remote = false,
  ): Promise<DeviceViewer> {
    const host = await this.ensureHost();
    const stream = await this.through(() => host.watch(deviceId));
    const held = this.hold(deviceId);
    if (held.viewers.size >= MobileDevicesService.MAX_VIEWERS) throw new ConflictException(TOO_MANY_VIEWERS);
    const viewer = new DeviceViewer(stream, held.control, write, remote, MobileDevicesService.MAX_LAG_FRAMES, () => {
      held.viewers.delete(viewer.id);
      if (held.viewers.size === 0) held.control.letGo();
      this.touch(deviceId);
    });
    held.viewers.set(viewer.id, viewer);
    return viewer;
  }

  acknowledge(deviceId: string, viewer: string, sequence: number): void {
    this.held.get(deviceId)?.viewers.get(viewer)?.acknowledge(sequence);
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

  async operate<Result>(deviceId: string, work: (host: MobileDevicesHost) => Promise<Result>): Promise<Result> {
    const host = await this.ensureHost();
    const held = this.hold(deviceId);
    const result = await held.control.act(() => this.through(() => work(host)));
    this.touch(deviceId);
    return result;
  }

  operateInput(deviceId: string, events: MobileDeviceInput[]): Promise<void> {
    return this.operate(deviceId, (host) =>
      host.input(
        deviceId,
        events.map((event) => this.hostInput(event)),
      ),
    );
  }

  postures(deviceId: string): MobileDevicePostureState {
    return this.host?.postures(deviceId) ?? MobileDevicesService.NO_POSTURES;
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

  private async ensureHost(): Promise<MobileDevicesHost> {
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

  private exited(host: MobileDevicesHost, reason: string): void {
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
    for (const viewer of held.viewers.values()) viewer.stopFrames();
    held.viewers.clear();
    held.control.dispose();
  }

  private endRemoteViewers(): void {
    for (const held of this.held.values())
      for (const viewer of [...held.viewers.values()]) if (viewer.remote) viewer.end(MOBILE_DEVICES_NOT_SHARED);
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
