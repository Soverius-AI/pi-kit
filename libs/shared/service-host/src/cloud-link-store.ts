import {
  CloudHostLinkSchema,
  CloudHostLinkSetupSchema,
  RemoteCapabilityTokenSchema,
  type CloudHostLink,
} from '@pi-kit/remote-protocol';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import type { BackendEndpoint } from './backend';

const enrollmentSchema = CloudHostLinkSchema.extend({
  key: RemoteCapabilityTokenSchema,
  directAccessLocked: z.boolean().optional(),
});
const pendingSchema = enrollmentSchema.omit({ id: true, directAccessLocked: true }).extend({ fingerprint: z.string() });
type Enrollment = z.infer<typeof enrollmentSchema>;
export type CloudBackendLink = Pick<Enrollment, 'origin' | 'id' | 'key'> & { workspaceRoot: string };

export class CloudLinkStore {
  static readonly connectorLineLength = 300;
  private readonly profile: string;
  private readonly pending: string;
  private readonly connectorEntry: string;
  private enrollment?: Enrollment;
  private connector?: ChildProcess;
  private retry?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly dataDir: string,
    backendEntry: string,
    private readonly log: (message: string) => void,
  ) {
    this.profile = join(dataDir, 'cloud-host', 'connection.json');
    this.pending = join(dirname(this.profile), 'setup.json');
    const installed = join(dirname(backendEntry), 'remote-connector.cjs');
    this.connectorEntry = existsSync(installed)
      ? installed
      : join(dirname(backendEntry), '..', 'remote-connector', 'main.cjs');
    if (existsSync(this.profile)) {
      try {
        this.enrollment = enrollmentSchema.parse(JSON.parse(readFileSync(this.profile, 'utf8')));
      } catch {
        this.log('The Cloud connection could not be read. Local access is available.');
      }
    }
  }

  status(): CloudHostLink | null {
    if (!this.enrollment) return null;
    const { origin, id } = this.enrollment;
    return { origin, id };
  }

  get directAccessLocked(): boolean {
    return !!this.enrollment?.directAccessLocked;
  }

  async lockDirectAccess(locked: boolean): Promise<void> {
    if (!this.enrollment || this.directAccessLocked === locked) return;
    const enrollment = { ...this.enrollment, directAccessLocked: locked };
    await this.save(this.profile, enrollment);
    this.enrollment = enrollment;
  }

  async enroll(value: unknown): Promise<boolean> {
    if (this.enrollment) throw new Error('This computer already has a Cloud workspace. Disconnect it first.');
    if (!existsSync(this.connectorEntry)) throw new Error('This pi-kit installation is missing the Cloud connector.');
    const setup = CloudHostLinkSetupSchema.safeParse(value);
    if (!setup.success) throw new Error('Enter your Cloud HTTPS address and the setup code from Cloud.');
    const { origin, code } = setup.data;
    const fingerprint = createHash('sha256').update(code).digest('hex');
    await mkdir(dirname(this.profile), { recursive: true, mode: 0o700 });
    const previous = await readFile(this.pending, 'utf8')
      .then((source) => pendingSchema.parse(JSON.parse(source)))
      .catch(() => undefined);
    const pending =
      previous?.origin === origin && previous.fingerprint === fingerprint
        ? previous
        : { origin, fingerprint, key: randomBytes(32).toString('base64url') };
    if (pending !== previous) await this.save(this.pending, pending);
    const response = await fetch(origin + '/api/remote/cloud/workspace-enrollments/redeem', {
      method: 'POST',
      headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectorKey: pending.key }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    }).catch(() => {
      throw new Error('Could not reach pi-kit Cloud. Check the address, connection, and certificate.');
    });
    if (!response.ok) {
      if (response.status === 401) await rm(this.pending, { force: true });
      throw new Error(
        response.status >= 500
          ? 'Cloud could not finish setup. Try again with the same code.'
          : 'Cloud could not accept this setup code. Check that the code is current and belongs to this server.',
      );
    }
    const { id } = CloudHostLinkSchema.pick({ id: true }).parse(await response.json());
    const enrollment = { origin, id, key: pending.key };
    await this.save(this.profile, enrollment);
    this.enrollment = enrollment;
    await rm(this.pending, { force: true }).catch(() => this.log('Could not clear the completed Cloud setup.'));
    return true;
  }

  private async save(path: string, value: Enrollment | z.infer<typeof pendingSchema>): Promise<void> {
    const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  async disconnect(): Promise<boolean> {
    await rm(this.pending, { force: true });
    const linked = Boolean(this.enrollment);
    await rm(this.profile, { force: true });
    this.enrollment = undefined;
    this.stop();
    return linked;
  }

  link(): CloudBackendLink | null {
    if (!this.enrollment) return null;
    const { origin, id, key } = this.enrollment;
    return { origin, id, key, workspaceRoot: join(this.dataDir, 'cloud-workspaces', id) };
  }

  connectorEnvironment(): NodeJS.ProcessEnv | undefined {
    const link = this.link();
    if (!link) return undefined;
    return {
      PI_KIT_MANAGED_REMOTE: '1',
      PI_KIT_REMOTE_URL: link.origin,
      PI_KIT_REMOTE_HOST_ID: link.id,
      PI_KIT_REMOTE_CONNECTOR_KEY: link.key,
      PI_KIT_WORKSPACE: '1',
      PI_KIT_WORKSPACE_ROOT: link.workspaceRoot,
    };
  }

  start(endpoint: BackendEndpoint): void {
    const environment = this.connectorEnvironment();
    if (!environment || this.connector || this.retry) return;
    const connector = spawn(process.execPath, [this.connectorEntry, '--control'], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: {
        ...process.env,
        ...environment,
        ELECTRON_RUN_AS_NODE: '1',
        PI_KIT_PORT: String(endpoint.port),
        PI_KIT_TOKEN: endpoint.token,
      },
    });
    this.connector = connector;
    if (connector.stderr)
      createInterface({ input: connector.stderr }).on('line', (line) => {
        if (line.trim()) this.log(`Cloud connector: ${line.slice(0, CloudLinkStore.connectorLineLength)}`);
      });
    const exited = () => {
      if (this.connector !== connector) return;
      this.connector = undefined;
      this.log('The Cloud connector stopped. Reconnecting in 30 seconds.');
      this.retry = setTimeout(() => {
        this.retry = undefined;
        this.start(endpoint);
      }, 30_000);
      this.retry.unref();
    };
    connector.on('error', exited);
    connector.on('exit', exited);
  }

  stop(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    const connector = this.connector;
    this.connector = undefined;
    connector?.kill();
  }
}
