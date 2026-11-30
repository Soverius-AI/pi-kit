import { MobileDevicesPlatform } from './platform.js';
import {
  MobileDevicesError,
  SidecarEnvironment,
  type MobileDevice,
  type MobileDeviceFrame,
  type MobileDevicePlatform,
  type MobileDeviceStatus,
  type SidecarCall,
  type SidecarConfig,
  type SidecarMessage,
} from './protocol.js';
import { DeviceSession } from './sidecar/device-session.js';
import { EmulatorApps } from './sidecar/emulator-apps.js';
import { HelperDeadlines } from './sidecar/helper-deadlines.js';
import { LoopbackGuard } from './sidecar/loopback-guard.js';
import { SimulatorApps } from './sidecar/simulator-apps.js';
import { SimulatorHinge } from './sidecar/simulator-hinge.js';
import { TapflowConnection } from './sidecar/tapflow-connection.js';
import { TapflowRelay } from './sidecar/tapflow-relay.js';
import {
  TapflowRuntime,
  type TapflowAgent,
  type TapflowAgentOptions,
  type TapflowAndroidModule,
  type TapflowIosModule,
} from './sidecar/tapflow-runtime.js';

interface ListedDevice extends MobileDevice {
  sessionId: string;
}

class Sidecar {
  private static readonly MAX_PENDING_FRAMES = 45;
  private readonly runtime: TapflowRuntime;
  private readonly agents: TapflowAgent[] = [];
  private readonly sessions = new Map<string, DeviceSession>();
  private readonly releasing = new Set<Promise<void>>();
  private readonly platforms: MobileDevicePlatform[] = [];
  private hinge: SimulatorHinge | undefined;
  private apps: SimulatorApps | undefined;
  private emulatorApps: EmulatorApps | undefined;
  private relay: TapflowRelay | undefined;
  private control: TapflowConnection | undefined;
  private pendingFrames = 0;
  private skippingFrames = false;
  private stopping: Promise<void> | undefined;

  constructor(private readonly config: SidecarConfig) {
    this.runtime = new TapflowRuntime(config.runtime);
  }

  async start(): Promise<void> {
    LoopbackGuard.install();
    this.relay = await TapflowRelay.start(this.runtime, this.config.dataDir, process.env);
    await this.connectAgents();
    this.control = await TapflowConnection.open(this.relay.socketUrl, this.runtime.socket());
    process.on('message', (call: SidecarCall) => void this.answer(call));
    process.on('disconnect', () => void this.stop().finally(() => process.exit(0)));
    for (const signal of ['SIGTERM', 'SIGINT'] as const)
      process.on(signal, () => void this.stop().finally(() => process.exit(0)));
    this.send({ type: 'ready', platforms: this.platforms });
  }

  private async connectAgents(): Promise<void> {
    const wanted = this.config.platforms ?? ['ios', 'android'];
    if (wanted.length === 0) return;
    const support = await new MobileDevicesPlatform().support();
    const options: TapflowAgentOptions = {
      lean: false,
      sleepBlocker: { acquire: () => undefined, release: () => undefined },
      ...(this.config.devices?.length === 1 ? { deviceFilter: this.config.devices[0] as string } : {}),
    };
    if (wanted.includes('ios') && support.ios.supported && this.runtime.has('@tapflowio/ios-agent')) {
      const { IOSAgent } = await this.runtime.load<TapflowIosModule>('@tapflowio/ios-agent');
      if (!(await HelperDeadlines.release(this.runtime)))
        console.error('[mobile-devices] the helper of folding simulators restarts after its commands.');
      await this.connectAgent('ios', new IOSAgent(options));
    }
    if (wanted.includes('android') && support.android.supported && this.runtime.has('@tapflowio/android-agent')) {
      if (process.platform !== 'darwin') process.env['TAPFLOW_ANDROID_BACKEND'] ??= 'scrcpy';
      const { AndroidAgent } = await this.runtime.load<TapflowAndroidModule>('@tapflowio/android-agent');
      await this.connectAgent('android', new AndroidAgent(options));
      const adb = await new MobileDevicesPlatform().adb();
      if (adb) this.emulatorApps = new EmulatorApps(adb);
    }
  }

  private async connectAgent(platform: MobileDevicePlatform, agent: TapflowAgent): Promise<void> {
    try {
      await agent.connect((this.relay as TapflowRelay).socketUrl);
      this.agents.push(agent);
      this.platforms.push(platform);
      if (platform === 'ios') {
        this.hinge = new SimulatorHinge(agent);
        this.apps = new SimulatorApps(agent);
      }
    } catch (error) {
      console.error(`[mobile-devices] the ${platform} agent did not start: ${MobileDevicesError.from(error).message}`);
    }
  }

  private async answer(call: SidecarCall): Promise<void> {
    try {
      this.send({ type: 'reply', id: call.id, ok: true, value: await this.dispatch(call) });
    } catch (error) {
      const failure = MobileDevicesError.from(error);
      this.send({ type: 'reply', id: call.id, ok: false, code: failure.code, message: failure.message });
    }
    if (call.op === 'stop') process.exit(0);
  }

  private async dispatch(call: SidecarCall): Promise<unknown> {
    switch (call.op) {
      case 'list':
        return (await this.list()).map(({ sessionId: _sessionId, ...device }) => device);
      case 'boot': {
        const session = await this.session(call.deviceId);
        const boot = await session.boot();
        if (session.bezel) this.send({ type: 'bezel', deviceId: call.deviceId, bezel: session.bezel });
        this.send({ type: 'postures', deviceId: call.deviceId, postures: session.postures });
        return boot;
      }
      case 'release':
        await this.release(call.deviceId);
        return null;
      case 'keyframe':
        return (this.relay as TapflowRelay).requestKeyframe(this.held(call.deviceId).sessionId);
      case 'input':
        await this.held(call.deviceId).input(call.events);
        return null;
      case 'screenshot':
        return this.held(call.deviceId).screenshot(call.format);
      case 'launch':
        await this.held(call.deviceId).launch(call.app);
        return null;
      case 'elements':
        return this.held(call.deviceId).elements();
      case 'stop':
        await this.stop();
        return null;
    }
  }

  private async list(): Promise<ListedDevice[]> {
    const control = this.control;
    if (!control?.open) throw new MobileDevicesError('unavailable', 'The device relay is not connected.');
    const reply = await control.request(
      { type: 'agents:list' },
      (message) => message.type === 'agents:listed',
      10_000,
      'The device list',
    );
    const sessions = (reply['sessions'] ?? []) as { devices?: Record<string, unknown>[] }[];
    const devices = new Map<string, ListedDevice>();
    for (const device of sessions.flatMap((session) => session.devices ?? [])) {
      const id = device['id'];
      const sessionId = device['sessionId'];
      const platform = device['platform'];
      if (typeof id !== 'string' || typeof sessionId !== 'string') continue;
      if (platform !== 'ios' && platform !== 'android') continue;
      if (this.config.devices && !this.config.devices.includes(id)) continue;
      devices.set(id, {
        id,
        sessionId,
        platform,
        name: typeof device['name'] === 'string' ? device['name'] : id,
        status: this.status(device['status']),
        ...(typeof device['osVersion'] === 'string' ? { osVersion: device['osVersion'] } : {}),
      });
    }
    return [...devices.values()];
  }

  private status(value: unknown): MobileDeviceStatus {
    return value === 'booted' || value === 'shutdown' ? value : 'unknown';
  }

  private async session(deviceId: string): Promise<DeviceSession> {
    const existing = this.sessions.get(deviceId);
    if (existing) return existing;
    const relay = this.relay as TapflowRelay;
    const device = (await this.list()).find((entry) => entry.id === deviceId);
    if (!device) throw new MobileDevicesError('not-found', `No device has the id ${deviceId}.`);
    const raced = this.sessions.get(deviceId);
    if (raced) return raced;
    const connection = await TapflowConnection.open(relay.socketUrl, this.runtime.socket());
    const session = new DeviceSession(
      deviceId,
      device.sessionId,
      connection,
      relay,
      device.platform,
      device.platform === 'ios' ? this.hinge : undefined,
      device.platform === 'ios' ? this.apps : this.emulatorApps,
    );
    session.onFrame = (frame) => this.forward(frame);
    session.onBezel = (bezel) => this.send({ type: 'bezel', deviceId, bezel });
    session.onPostures = (postures) => this.send({ type: 'postures', deviceId, postures });
    session.onEnd = (reason) => {
      if (this.sessions.get(deviceId) !== session) return;
      this.sessions.delete(deviceId);
      this.send({ type: 'ended', deviceId, reason });
    };
    this.sessions.set(deviceId, session);
    return session;
  }

  private held(deviceId: string): DeviceSession {
    const session = this.sessions.get(deviceId);
    if (!session) throw new MobileDevicesError('unavailable', `The device ${deviceId} is not started.`);
    return session;
  }

  private release(deviceId: string): Promise<void> {
    const session = this.sessions.get(deviceId);
    if (!session) return Promise.resolve();
    this.sessions.delete(deviceId);
    const released = (async () => {
      try {
        if (session.cold) await session.shutdown();
      } finally {
        session.leave();
      }
    })();
    this.releasing.add(released);
    return released.finally(() => this.releasing.delete(released));
  }

  private forward(frame: MobileDeviceFrame): void {
    if (this.pendingFrames >= Sidecar.MAX_PENDING_FRAMES) this.skippingFrames = true;
    if (this.skippingFrames && (this.pendingFrames > 0 || !frame.keyframe)) return;
    this.skippingFrames = false;
    this.pendingFrames += 1;
    this.send({ type: 'frame', frame }, () => {
      this.pendingFrames -= 1;
    });
  }

  private stop(): Promise<void> {
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  private async shutdown(): Promise<void> {
    await Promise.allSettled([...this.releasing]);
    for (const session of this.sessions.values()) {
      if (session.cold)
        await session.shutdown().catch((error: unknown) => {
          console.error(`[mobile-devices] ${session.deviceId}: ${MobileDevicesError.from(error).message}`);
        });
      session.leave();
    }
    this.sessions.clear();
    this.control?.close();
    for (const agent of this.agents) agent.disconnect();
    await this.relay?.stop();
  }

  static async main(): Promise<void> {
    try {
      await new Sidecar(SidecarEnvironment.decode(process.env)).start();
    } catch (error) {
      const message = MobileDevicesError.from(error).message;
      console.error(`[mobile-devices] ${message}`);
      if (process.connected && process.send)
        process.send({ type: 'fatal', message } satisfies SidecarMessage, undefined, undefined, () => process.exit(1));
      else process.exit(1);
    }
  }

  private send(message: SidecarMessage, done?: () => void): void {
    if (!process.connected || !process.send) {
      done?.();
      return;
    }
    process.send(message, undefined, undefined, () => done?.());
  }
}

await Sidecar.main();
