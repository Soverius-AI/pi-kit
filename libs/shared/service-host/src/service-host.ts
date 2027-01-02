import type { Serializable } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ConsoleTransferSchema } from '@pi-kit/remote-protocol';
import { InstanceKeyRequestSchema } from '@pi-kit/protocol';
import type { BackendEndpoint, Health, RunningBackend, SpawnOptions } from './backend';
import type { HostLevel } from './discovery';
import { DatabaseReset } from './database-reset';
import { CloudLinkStore } from './cloud-link-store';
import { RpcError, type RpcPeer } from './host-channel';
import { ConsoleCreate, consoleHost, consoleMachines, consoleTarget } from './host-process';
import {
  type DesktopAnswer,
  detachedAnswer,
  fields,
  type HostAttachment,
  type HostStatus,
  isRemoteDeviceId,
  isRemotePort,
  type StartupFailure,
  startupFailureOf,
} from './host-protocol';
import { InstanceKeyError, type InstanceKeyEncryption, InstanceKeyStore } from './instance-key';
import { MigratingSealing } from './instance-key-sealing';
import type { OwnerAccess } from './owner-gateway';
import type { RemoteAccess } from './remote-access';
import { BackendActivity, type SleepGuard } from './sleep-guard';
import { WatchdogSettings } from './watchdog-settings';
import {
  BackendWatchdog,
  DEFAULT_WATCHDOG_OPTIONS,
  type BackendHandle,
  type WatchdogOptions,
  type WatchdogStatus,
} from './watchdog';

/** Where the backend comes from and what it is told; the host's own environment (PATH, PI_KIT_LOG_DIR, proxies) passes through. */
export type HostConfig = Omit<SpawnOptions, 'env' | 'onOutput'>;

export type LaunchedBackend = BackendHandle & { running: RunningBackend; health: Health };

export type RemoteAccessControl = Pick<
  RemoteAccess,
  | 'status'
  | 'start'
  | 'stop'
  | 'beginPairing'
  | 'approvePairing'
  | 'rejectPairing'
  | 'revokeDevice'
  | 'setupUrl'
  | 'setDirectAccessLocked'
  | 'restore'
  | 'dispose'
>;

export interface ServiceHostDeps {
  allocate(): Promise<BackendEndpoint>;
  spawn(endpoint: BackendEndpoint, options: SpawnOptions): RunningBackend;
  /** Runs `spawnIt` and resolves once that backend is healthy (`launchForWatchdog`). */
  launch(spawnIt: () => RunningBackend): Promise<LaunchedBackend>;
  ping(endpoint: BackendEndpoint): Promise<Health | undefined>;
  output(chunk: Buffer, stream: 'stdout' | 'stderr'): void;
  log(line: string): void;
  schedule(fn: () => void, ms: number): () => void;
  now(): number;
  exit(code: number): void;
  remote?: RemoteAccessControl;
  /** Resume remembered phone access once the backend is up (off for smoke runs). */
  restoreRemote?: boolean;
  /** Held while a thread runs or a background agent is active. */
  sleepGuard?: SleepGuard;
  /** Seals the instance key in this process; without it only an attached desktop can. */
  hostSealing?: InstanceKeyEncryption;
  /** The owner's browser door, open while the host is. */
  owner?: OwnerAccess;
  /** The web app of this host's install, handed to an attaching desktop. */
  rendererRoot?: string;
}

/** Longer than the backend's own shutdown grace (15 s), so a clean shutdown is never cut short. */
const STOP_GRACE_MS = 20_000;
const KEY_UNAVAILABLE = { error: 'Protected instance key operation unavailable.', errorCode: 'unavailable' };

/** Only PI_KIT_DATA_DIR is required: a packaged host finds backend, renderer and version beside itself, even in a moving AppImage mount. */
export function hostConfigFromEnv(
  env: NodeJS.ProcessEnv,
  hostDir: string,
): HostConfig & { rendererRoot: string; level: HostLevel } {
  const dataDir = env['PI_KIT_DATA_DIR'];
  if (!dataDir) throw new Error('PI_KIT_DATA_DIR is required to start the pi-kit service host.');
  return {
    entry: env['PI_KIT_BACKEND_ENTRY'] || join(hostDir, 'main.js'),
    origin: env['PI_KIT_ORIGIN'] || 'app://pi-kit',
    dataDir,
    cwd: env['PI_KIT_CWD'] || homedir(),
    version: env['PI_KIT_VERSION'] || bundledVersion(hostDir),
    rendererRoot: env['PI_KIT_RENDERER_ROOT'] || join(hostDir, '..', 'renderer', 'browser'),
    level:
      env['PI_KIT_SERVICE_LEVEL'] === 'login' || env['PI_KIT_SERVICE_LEVEL'] === 'serve'
        ? env['PI_KIT_SERVICE_LEVEL']
        : 'app',
  };
}

/** The install's version: the desktop app's asar beside the host, or the npm package that holds it. */
export function bundledVersion(hostDir: string): string {
  for (const path of [join(hostDir, '..', 'app.asar', 'package.json'), join(hostDir, '..', 'package.json')]) {
    try {
      const version = (JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }).version;
      if (typeof version === 'string') return version;
    } catch {
      // Not this layout.
    }
  }
  return 'unknown';
}

/** Owns the backend (one port and token for its life) whether or not a desktop is attached; the desktop asks for the first start so it can answer a broken database. */
export class ServiceHost {
  static readonly CLOUD_LINK_BUSY = 'Wait for pi-kit to finish starting before changing the Cloud connection.';
  private endpoint: BackendEndpoint | undefined;
  private watchdog: BackendWatchdog | undefined;
  private starting: Promise<{ bootId?: string }> | undefined;
  private bootId: string | undefined;
  private stopping = false;
  private generation = 0;
  private current: RunningBackend | undefined;
  private readonly backends = new Map<number, RunningBackend>();
  private startupFailure: StartupFailure | undefined;
  private status: WatchdogStatus = { state: 'starting', restarts: 0 };
  private desktop: RpcPeer | undefined;
  private keys: InstanceKeyStore;
  private activity: BackendActivity | undefined;
  private watchdogEnabled: boolean;
  private readonly cloudLink: CloudLinkStore;
  private cloudLinkChanging = false;
  private cloudLinkUnannounced = false;

  constructor(
    private readonly config: HostConfig,
    private readonly deps: ServiceHostDeps,
    private readonly watchdogOptions: WatchdogOptions = DEFAULT_WATCHDOG_OPTIONS,
  ) {
    this.watchdogEnabled = WatchdogSettings.read(config.dataDir);
    this.keys = this.keyStore();
    this.cloudLink = new CloudLinkStore(config.dataDir, config.entry, deps.log);
  }

  /** The backend's address, for phone access; fixed once `open()` resolved. */
  get backend(): BackendEndpoint | undefined {
    return this.endpoint;
  }

  async open(): Promise<void> {
    this.endpoint = await this.deps.allocate();
    await this.deps.remote?.setDirectAccessLocked(this.cloudLink.directAccessLocked);
    // A build without the renderer (development) has no browser door; the rest of the host does not depend on it.
    await this.deps.owner
      ?.listen()
      .catch((error: Error) => this.deps.log(`browser access unavailable: ${error.message}`));
  }

  /**
   * A connection that proved the token. It may ask and command (the `pi-kit` command does); it becomes the desktop, which
   * the backend's requests go to and whose storage seals the instance key, only by calling `attach`. A newer desktop
   * replaces an older one.
   */
  accept(peer: RpcPeer): void {
    peer.onClose(() => {
      if (this.desktop !== peer) return;
      this.desktop = undefined;
      this.deps.log('desktop detached');
    });
    peer.handle('attach', (): HostAttachment => {
      if (!this.endpoint) throw new RpcError('The service host is not open yet.');
      const previous = this.desktop;
      this.desktop = peer;
      this.deps.log('desktop attached');
      if (previous && previous !== peer) previous.close();
      const pid = this.current?.child.pid;
      const rendererRoot = this.deps.rendererRoot;
      return {
        endpoint: this.endpoint,
        status: this.status,
        ...(pid ? { backendPid: pid } : {}),
        ...(rendererRoot ? { rendererRoot } : {}),
      };
    });
    peer.handle('status', (): HostStatus => {
      const pid = this.current?.child.pid;
      return {
        status: this.status,
        desktopAttached: !!this.desktop,
        ...(this.endpoint ? { backendUrl: this.endpoint.url } : {}),
        ...(pid ? { backendPid: pid } : {}),
      };
    });
    // What `attach` answers too, without becoming the desktop: for the `pi-kit` command's backend calls.
    peer.handle('backend', (): BackendEndpoint => {
      if (!this.endpoint || !this.current || this.status.state !== 'running')
        throw new RpcError('The backend is not running.');
      return { ...this.endpoint };
    });
    // The authenticated CLI may use the same native updater as Settings, without becoming the attached desktop.
    peer.handle('app-update', async (action) => {
      if (action !== 'check' && action !== 'download' && action !== 'install')
        throw new RpcError('Invalid app update action.');
      if (!this.desktop) throw new RpcError('No desktop app is attached.');
      const answer = await this.desktop.call<DesktopAnswer>('backend-request', { type: 'app-update', action });
      if (answer?.['error']) throw new RpcError(String(answer['error']));
      if (!answer?.['result']) throw new RpcError('The desktop did not answer the update request.');
      return answer['result'];
    });
    // `pi-kit console` hands a thread to the desktop's window. Only this socket reaches these: the backend's requests cannot.
    peer.handle('console.transfer', (target) =>
      this.askDesktop('console.transfer', ConsoleTransferSchema.parse(target)),
    );
    peer.handle('console.projects', (target) => this.askDesktop('console.projects', { host: consoleHost(target) }));
    peer.handle('console.create', (target) => this.askDesktop('console.create', ConsoleCreate.parse(target)));
    peer.handle('console.connect', (target) => this.askDesktop('console.connect', { host: consoleHost(target) }));
    peer.handle('console.directory', async () => consoleMachines(await this.askDesktop('console.directory')));
    peer.handle('console.open', async (target) => {
      await this.askDesktop('console.open', consoleTarget(target));
    });
    peer.handle('watchdog.status', () => this.watchdogSettings());
    peer.handle('watchdog.set', (enabled) => {
      if (typeof enabled !== 'boolean') throw new RpcError('Invalid watchdog preference.');
      return this.setWatchdog(enabled);
    });
    peer.handle('owner.link', () => {
      if (!this.deps.owner) throw new RpcError('This pi-kit has no browser access.');
      return this.deps.owner.link();
    });
    peer.handle('owner.revoke', () => this.deps.owner?.revokeAll());
    for (const [method, operation] of [
      ['database.reset', DatabaseReset.backup],
      ['database.restore', DatabaseReset.restore],
    ] as const)
      peer.handle(method, () => {
        if (this.desktop !== peer) throw new RpcError('Only the attached desktop app can reset or restore databases.');
        if (this.starting || this.watchdog || this.backends.size !== 0 || this.stopping)
          throw new RpcError('Cannot change databases while the backend is starting, running, or stopping.');
        const result = operation(this.config.dataDir);
        this.keys = this.keyStore();
        return result;
      });
    peer.handle('start', () => this.start());
    peer.handle('retry', () => this.watchdog?.retry());
    peer.handle('stop', () => void this.stop());
    peer.handle('remote.cloud.status', () => this.cloudLink.status());
    peer.handle('remote.cloud.connect', (value) => this.connectCloud(value));
    peer.handle('remote.cloud.disconnect', () => this.changeCloudLink(() => this.cloudLink.disconnect()));
    peer.on('app-update-event', (event) => this.toBackend(undefined, { type: 'app-update-event', event }));
    const remote = this.deps.remote;
    if (!remote) return;
    peer.handle('remote.status', () => remote.status());
    peer.handle('remote.setupUrl', () => remote.setupUrl());
    peer.handle('remote.beginPairing', () => remote.beginPairing());
    peer.handle('remote.stop', () => remote.stop());
    peer.handle('remote.start', (port) => {
      if (!isRemotePort(port)) throw new RpcError('Invalid remote access port');
      return remote.start(port);
    });
    for (const action of ['approvePairing', 'rejectPairing', 'revokeDevice'] as const)
      peer.handle(`remote.${action}`, (id) => {
        if (!isRemoteDeviceId(id)) throw new RpcError('Invalid remote access ID');
        return remote[action](id);
      });
  }

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.deps.log('service host stopping');
    this.cloudLink.stop();
    this.activity?.stop();
    await this.deps.remote?.dispose().catch(() => this.deps.log('Remote access could not shut down cleanly.'));
    await this.deps.owner?.close();
    const running = this.current;
    this.watchdog?.stop();
    running?.stop();
    if (running)
      await Promise.race([running.exited, new Promise<void>((resolve) => this.deps.schedule(resolve, STOP_GRACE_MS))]);
    this.deps.exit(0);
  }

  /**
   * The first start; a failure carries the backend's own reason as `data.failure`. Later calls answer the same start, and
   * one after a failure tries again (the desktop calls it after recreating a broken database).
   */
  start(): Promise<{ bootId?: string }> {
    if (this.watchdog) return Promise.resolve(this.bootId ? { bootId: this.bootId } : {});
    this.starting ??= this.firstStart().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private askDesktop(method: string, params?: unknown): Promise<unknown> {
    if (!this.desktop) return Promise.reject(new RpcError('No desktop app is attached.'));
    return this.desktop.call(method, params).catch((error: Error) => {
      throw error.message.startsWith('Unknown method')
        ? new RpcError('The attached desktop app is still starting, or too old for pi-kit console.')
        : error;
    });
  }

  private async connectCloud(value: unknown): Promise<void> {
    if (this.status.state !== 'running') throw new RpcError(ServiceHost.CLOUD_LINK_BUSY);
    await this.changeCloudLink(() => this.cloudLink.enroll(value));
  }

  private async changeCloudLink(change: () => Promise<boolean>): Promise<void> {
    if (this.cloudLinkChanging || this.stopping) throw new RpcError(ServiceHost.CLOUD_LINK_BUSY);
    this.cloudLinkChanging = true;
    try {
      if (await change()) {
        this.cloudLinkUnannounced = true;
        try {
          await this.deps.remote?.setDirectAccessLocked(this.cloudLink.directAccessLocked);
        } finally {
          this.announceCloudLink();
        }
      }
    } finally {
      this.cloudLinkChanging = false;
    }
  }

  private announceCloudLink(): void {
    if (this.stopping || this.status.state !== 'running' || !this.current || !this.endpoint) return;
    this.cloudLinkUnannounced = false;
    this.toBackend(undefined, { type: 'cloud-link-event', link: this.cloudLink.link() });
    this.cloudLink.start(this.endpoint);
  }

  private async firstStart(): Promise<{ bootId?: string }> {
    const endpoint = this.endpoint;
    if (!endpoint || this.stopping) throw new RpcError('The service host is not running.');
    if (DatabaseReset.clearCompleted(this.config.dataDir))
      this.deps.log('database reset: the backup had completed; cleared its leftover marker');
    this.startupFailure = undefined;
    let first: LaunchedBackend;
    try {
      first = await this.deps.launch(() => this.spawn(endpoint));
    } catch (error) {
      const failure = this.startupFailure;
      throw new RpcError(error instanceof Error ? error.message : String(error), failure ? { failure } : undefined);
    }
    if (this.stopping) {
      first.kill();
      throw new RpcError('The service host is stopping.');
    }
    let adopted: LaunchedBackend | undefined = first;
    this.bootId = first.health.bootId;
    this.watchdog = new BackendWatchdog(
      {
        launch: async () => {
          const handle = adopted ?? (await this.deps.launch(() => this.spawn(endpoint)));
          adopted = undefined;
          return handle;
        },
        ping: async () => !!(await this.deps.ping(endpoint)),
        schedule: (fn, ms) => this.deps.schedule(fn, ms),
        now: () => this.deps.now(),
        report: (status) => {
          this.status = status;
          if (status.state === 'running' && (this.cloudLink.status() || this.cloudLinkUnannounced))
            this.announceCloudLink();
          this.desktop?.emit('status', status);
        },
      },
      { ...this.watchdogOptions, enabled: this.watchdogEnabled },
    );
    this.watchdog.start();
    const guard = this.deps.sleepGuard;
    if (guard) {
      this.activity = new BackendActivity(
        () => this.endpoint,
        (active) => (active ? guard.hold() : guard.release()),
      );
      this.activity.start();
    }
    if (this.deps.restoreRemote)
      void this.deps.remote
        ?.restore()
        .catch(() => this.deps.log('Remembered remote access could not be restored; local work remains available.'));
    return this.bootId ? { bootId: this.bootId } : {};
  }

  private spawn(endpoint: BackendEndpoint): RunningBackend {
    const generation = ++this.generation;
    const running = this.deps.spawn(endpoint, {
      ...this.config,
      onOutput: (chunk, stream) => this.deps.output(chunk, stream),
    });
    this.backends.set(generation, running);
    this.current = running;
    running.child.on('message', (message: unknown) => this.fromBackend(generation, message));
    void running.exited.then(() => {
      this.backends.delete(generation);
      if (this.current === running) {
        this.current = undefined;
        this.cloudLink.stop();
      }
    });
    this.deps.log(`backend started, pid ${running.child.pid}, ${running.url}`);
    this.desktop?.emit('spawned', { pid: running.child.pid });
    return running;
  }

  private fromBackend(generation: number, value: unknown): void {
    const failure = startupFailureOf(value);
    if (failure) {
      this.startupFailure = failure;
      return;
    }
    const id = fields(value)?.['id'];
    if (typeof id !== 'string') return;
    void this.answer(generation, value).then((body) => {
      if (body) this.toBackend(generation, { type: 'desktop-answer', id, ...body });
    });
  }

  private async answer(generation: number, value: unknown): Promise<DesktopAnswer> {
    const message = fields(value);
    if (message?.['type'] === 'instance-key') return this.instanceKey(generation, message['keyRequest']);
    if (message?.['type'] === 'cloud-link')
      return generation !== this.generation || this.stopping
        ? { error: 'The service host is stopping.', errorCode: 'unavailable' }
        : { result: this.cloudLink.link() };
    if (message?.['type'] === 'direct-access') {
      const locked = message['locked'];
      if (generation !== this.generation || this.stopping || typeof locked !== 'boolean')
        return { error: 'The service host is stopping.', errorCode: 'unavailable' };
      try {
        await this.cloudLink.lockDirectAccess(locked);
        const applied = this.deps.remote?.setDirectAccessLocked(this.cloudLink.directAccessLocked);
        if (this.cloudLink.directAccessLocked) await applied;
        else
          void applied?.catch(() => this.deps.log('Remote access could not be restored after the Cloud lock ended.'));
        return { result: {} };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error), errorCode: 'failed' };
      }
    }
    if (message?.['type'] === 'watchdog' || message?.['type'] === 'backend-restart') {
      if (generation !== this.generation || this.stopping)
        return { error: 'The service host is stopping.', errorCode: 'unavailable' };
      try {
        if (message['type'] === 'backend-restart') {
          if (!this.watchdog) throw new Error('The backend is not running.');
          this.watchdog.restartOnExit();
          return { result: {} };
        }
        const enabled = message['enabled'];
        if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error('Invalid watchdog preference.');
        return { result: enabled === undefined ? this.watchdogSettings() : this.setWatchdog(enabled) };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error), errorCode: 'failed' };
      }
    }
    const desktop = this.desktop;
    if (desktop) {
      try {
        return await desktop.call<DesktopAnswer>('backend-request', value);
      } catch {
        // The desktop went away during the request; answer as if it had never been there.
      }
    }
    return detachedAnswer(value);
  }

  private watchdogSettings(): { enabled: boolean; supported: true } {
    return { enabled: this.watchdogEnabled, supported: true };
  }

  private setWatchdog(enabled: boolean): { enabled: boolean; supported: true } {
    if (this.stopping) throw new RpcError('The service host is stopping.');
    WatchdogSettings.write(this.config.dataDir, enabled);
    this.watchdogEnabled = enabled;
    this.watchdog?.setEnabled(enabled);
    this.deps.log(`backend watchdog ${enabled ? 'enabled' : 'disabled'}`);
    return this.watchdogSettings();
  }

  private async instanceKey(generation: number, request: unknown): Promise<DesktopAnswer> {
    const parsed = InstanceKeyRequestSchema.safeParse(request);
    if (generation !== this.generation || this.stopping || !parsed.success) return KEY_UNAVAILABLE;
    const key = parsed.data;
    try {
      const result =
        key.action === 'info'
          ? await this.keys.info(key.instanceId, key.create)
          : await this.keys.sign(key.instanceId, key.claims);
      return { result };
    } catch (error) {
      this.deps.log(`instance key unavailable (${error instanceof InstanceKeyError ? error.code : 'failed'})`);
      return error instanceof InstanceKeyError ? { ...KEY_UNAVAILABLE, error: error.message } : KEY_UNAVAILABLE;
    }
  }

  private keyStore(): InstanceKeyStore {
    const sealing = this.deps.hostSealing ? new MigratingSealing(this.deps.hostSealing, this.sealing) : this.sealing;
    return new InstanceKeyStore(() => InstanceKeyStore.file(this.config.dataDir), sealing);
  }

  /** The desktop's safeStorage: the seal of keys made before the host sealed its own, and the fallback where the host cannot seal. */
  private get sealing(): InstanceKeyEncryption {
    const desktop = (): RpcPeer => {
      if (!this.desktop) throw new Error('No desktop attached.');
      return this.desktop;
    };
    return {
      available: async () => !!this.desktop && (await this.desktop.call<boolean>('seal.available')) === true,
      encrypt: async (value) => Buffer.from(await desktop().call<string>('seal.encrypt', value), 'base64'),
      decrypt: (value) => desktop().call<string>('seal.decrypt', value.toString('base64')),
    };
  }

  private toBackend(generation: number | undefined, message: unknown): void {
    const running = generation === undefined ? this.current : this.backends.get(generation);
    if (running?.child.connected) running.child.send(message as Serializable);
  }
}
