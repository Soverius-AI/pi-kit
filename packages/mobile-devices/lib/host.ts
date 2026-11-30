import { fork, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DeviceStream } from './device-stream.js';
import {
  MobileDevicePose,
  MobileDevicesError,
  SidecarEnvironment,
  type MobileDevice,
  type MobileDeviceBoot,
  type MobileDeviceElement,
  type MobileDeviceInput,
  type MobileDevicePlatform,
  type MobileDevicePostures,
  type MobileDeviceScreenshot,
  type MobileDeviceScreenshotFormat,
  type SidecarCall,
  type SidecarConfig,
  type SidecarMessage,
  type SidecarRequest,
  type SidecarResults,
} from './protocol.js';

export { DeviceStream, DeviceStreamViewer, type DeviceStreamViewerOptions } from './device-stream.js';
export { FrameEnvelope, type EnvelopedFrame } from './frame-envelope.js';
export {
  MobileDevicesPlatform,
  type MobileDevicesPlatformOptions,
  type MobileDevicesRequirement,
  type MobileDevicesSupport,
} from './platform.js';
export {
  MobileDevicesError,
  type MobileDevice,
  type MobileDeviceBezel,
  type MobileDeviceBoot,
  type MobileDeviceCodec,
  type MobileDeviceElement,
  type MobileDeviceFrame,
  type MobileDeviceInput,
  type MobileDeviceKeyModifier,
  type MobileDevicePlatform,
  type MobileDevicePosture,
  type MobileDevicePostures,
  type MobileDeviceRotation,
  type MobileDeviceScreenshot,
  type MobileDeviceScreenshotFormat,
  type MobileDevicesErrorCode,
  type MobileDeviceStatus,
} from './protocol.js';
export { MobileDevicesSettings, type MobileDevicesPreferences } from './settings.js';
export {
  MobileDevicesRuntime,
  type MobileDevicesRuntimeOptions,
  type RuntimeManifest,
  type RuntimePackage,
  type RuntimeProgress,
} from './runtime.js';

export interface MobileDevicesHostOptions {
  runtime: string;
  dataDir: string;
  platforms?: MobileDevicePlatform[];
  devices?: string[];
  sidecar?: string;
  env?: NodeJS.ProcessEnv;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  log?: (line: string) => void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class MobileDevicesHost {
  private static readonly TIMEOUTS: Record<SidecarRequest['op'], number> = {
    list: 15_000,
    boot: 200_000,
    release: 45_000,
    keyframe: 10_000,
    input: 60_000,
    screenshot: 45_000,
    launch: 75_000,
    elements: 360_000,
    stop: 60_000,
  };
  private static readonly START_MS = 60_000;
  private static readonly STOP_MS = 45_000;
  private readonly pending = new Map<number, Pending>();
  private readonly streams = new Map<string, DeviceStream>();
  private readonly exitListeners = new Set<(reason: string) => void>();
  private child: ChildProcess | undefined;
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private nextId = 1;
  private ready = false;

  constructor(private readonly options: MobileDevicesHostOptions) {}

  get running(): boolean {
    return this.ready;
  }

  start(): Promise<void> {
    if (this.ready) return Promise.resolve();
    this.starting ??= this.launch().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  stop(): Promise<void> {
    this.stopping ??= this.halt().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }

  onExit(listener: (reason: string) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  list(): Promise<MobileDevice[]> {
    return this.call({ op: 'list' });
  }

  async boot(deviceId: string): Promise<MobileDeviceBoot> {
    this.stream(deviceId);
    try {
      return await this.call({ op: 'boot', deviceId });
    } catch (error) {
      this.endStream(deviceId, MobileDevicesError.from(error).message);
      throw error;
    }
  }

  async watch(deviceId: string): Promise<DeviceStream> {
    this.stream(deviceId);
    await this.boot(deviceId);
    const stream = this.streams.get(deviceId);
    if (stream && !stream.closed) return stream;
    await this.call({ op: 'release', deviceId }).catch(() => undefined);
    throw new MobileDevicesError('unavailable', 'The device was released while it started.');
  }

  async release(deviceId: string): Promise<void> {
    this.endStream(deviceId, 'released');
    await this.call({ op: 'release', deviceId });
  }

  async input(deviceId: string, events: MobileDeviceInput[]): Promise<void> {
    await this.call({ op: 'input', deviceId, events });
  }

  async launchApp(deviceId: string, app: string): Promise<void> {
    await this.call({ op: 'launch', deviceId, app });
  }

  elements(deviceId: string): Promise<MobileDeviceElement[]> {
    return this.call({ op: 'elements', deviceId });
  }

  postures(deviceId: string): MobileDevicePostures {
    return this.streams.get(deviceId)?.postures ?? MobileDevicePose.NONE;
  }

  screenshot(deviceId: string, format: MobileDeviceScreenshotFormat = 'png'): Promise<MobileDeviceScreenshot> {
    return this.call({ op: 'screenshot', deviceId, format });
  }

  private stream(deviceId: string): DeviceStream {
    let stream = this.streams.get(deviceId);
    if (!stream) {
      stream = new DeviceStream(deviceId);
      stream.onStarved = () => void this.call({ op: 'keyframe', deviceId }).catch(() => undefined);
      this.streams.set(deviceId, stream);
    }
    return stream;
  }

  private endStream(deviceId: string, reason: string): void {
    const stream = this.streams.get(deviceId);
    this.streams.delete(deviceId);
    stream?.end(reason);
  }

  private launch(): Promise<void> {
    const config: SidecarConfig = {
      runtime: this.options.runtime,
      dataDir: this.options.dataDir,
      ...(this.options.platforms ? { platforms: this.options.platforms } : {}),
      ...(this.options.devices ? { devices: this.options.devices } : {}),
    };
    fs.mkdirSync(this.options.dataDir, { recursive: true });
    const child = fork(this.options.sidecar ?? fileURLToPath(new URL('./sidecar.js', import.meta.url)), [], {
      cwd: this.options.dataDir,
      env: { ...(this.options.env ?? process.env), [SidecarEnvironment.CONFIG]: SidecarEnvironment.encode(config) },
      serialization: 'advanced',
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    this.child = child;
    this.pipeLogs(child);
    return this.whenReady(child);
  }

  private pipeLogs(child: ChildProcess): void {
    for (const output of [child.stdout, child.stderr]) {
      output?.setEncoding('utf8');
      output?.on('data', (chunk: string) => {
        for (const line of chunk.split('\n')) if (line.trim()) this.options.log?.(line);
      });
    }
  }

  private whenReady(child: ChildProcess): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        settle(new MobileDevicesError('timeout', 'The device host did not start in time.'));
        this.kill(child);
      }, this.options.startTimeoutMs ?? MobileDevicesHost.START_MS);
      child.on('message', (message: SidecarMessage) => {
        if (message.type === 'ready') {
          this.ready = true;
          settle();
        } else if (message.type === 'fatal') settle(new MobileDevicesError('failed', message.message));
        else this.receive(message);
      });
      child.once('error', (error) => settle(new MobileDevicesError('failed', error.message, { cause: error })));
      child.once('exit', (code, signal) => {
        const reason = `The device host stopped (${signal ?? code ?? 'unknown'}).`;
        settle(new MobileDevicesError('failed', reason));
        this.exited(child, reason);
      });
    });
  }

  private receive(message: SidecarMessage): void {
    if (message.type === 'frame') {
      this.streams.get(message.frame.deviceId)?.push(message.frame);
      return;
    }
    if (message.type === 'bezel') {
      this.streams.get(message.deviceId)?.setBezel(message.bezel);
      return;
    }
    if (message.type === 'postures') {
      this.streams.get(message.deviceId)?.setPostures(message.postures);
      return;
    }
    if (message.type === 'ended') {
      this.endStream(message.deviceId, message.reason);
      return;
    }
    if (message.type !== 'reply') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(new MobileDevicesError(message.code, message.message));
  }

  private call<Request extends SidecarRequest>(request: Request): Promise<SidecarResults[Request['op']]> {
    const child = this.child;
    if (!child?.connected || !this.ready)
      return Promise.reject(new MobileDevicesError('unavailable', 'The device host is not running.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new MobileDevicesError('timeout', `The device host did not answer ${request.op} in time.`));
      }, MobileDevicesHost.TIMEOUTS[request.op]);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      child.send({ ...request, id } satisfies SidecarCall, (error) => {
        if (!error) return;
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new MobileDevicesError('unavailable', error.message, { cause: error }));
      });
    });
  }

  private async halt(): Promise<void> {
    await this.starting?.catch(() => undefined);
    const child = this.child;
    if (!child) return;
    const gone = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', () => resolve());
    });
    const grace = setTimeout(() => this.kill(child), this.options.stopTimeoutMs ?? MobileDevicesHost.STOP_MS);
    if (child.connected) await this.call({ op: 'stop' }).catch(() => undefined);
    else this.kill(child);
    await gone;
    clearTimeout(grace);
    if (process.platform !== 'win32') this.kill(child);
  }

  private kill(child: ChildProcess): void {
    if (child.pid === undefined) return;
    if (process.platform === 'win32') {
      spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      return;
    }
    this.signalGroup(child.pid, 'SIGKILL');
  }

  private signalGroup(pid: number, signal: NodeJS.Signals): void {
    try {
      process.kill(-pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
        this.options.log?.(`could not signal ${pid}: ${String(error)}`);
    }
  }

  private exited(child: ChildProcess, reason: string): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.ready = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new MobileDevicesError('unavailable', reason));
    }
    this.pending.clear();
    for (const deviceId of [...this.streams.keys()]) this.endStream(deviceId, reason);
    for (const listener of this.exitListeners) listener(reason);
  }
}
