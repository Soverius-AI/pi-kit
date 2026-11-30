import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { request, type Server } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { join } from 'node:path';
import { InstanceKeyStore, type InstanceKeyEncryption } from '../../libs/shared/service-host/src/instance-key';
import { RemoteAccessStores } from '../../libs/shared/service-host/src/remote-access-store';
import { RemoteGateway } from '../../libs/shared/service-host/src/remote-gateway';
import { startBackend, type Backend } from './instance';

export interface FixtureInstanceOptions {
  label: string;
  root: string;
  scratch: string;
  encryption: InstanceKeyEncryption;
}

export class FixtureInstance {
  private readonly directory: string;
  private keys: InstanceKeyStore;
  private backendProcess: Backend | undefined;
  private remote: RemoteGateway | undefined;
  private stores: RemoteAccessStores | undefined;
  private tls: Server | undefined;
  private local: URL | undefined;
  private identity = '';
  private address = '';

  private constructor(private readonly options: FixtureInstanceOptions) {
    this.directory = join(options.scratch, options.label);
    this.keys = this.keyStore();
  }

  static async start(options: FixtureInstanceOptions): Promise<FixtureInstance> {
    const instance = new FixtureInstance(options);
    await mkdir(instance.directory, { recursive: true });
    await instance.startBackend();
    await instance.backend.owner('/api/instance', 'PATCH', { name: options.label });
    await instance.serve();
    await instance.listen();
    return instance;
  }

  get label(): string {
    return this.options.label;
  }

  get id(): string {
    return this.identity;
  }

  get origin(): string {
    return this.address;
  }

  get backend(): Backend {
    assert.ok(this.backendProcess, 'the backend of the fixture instance is running');
    return this.backendProcess;
  }

  get project(): string {
    return this.backend.project;
  }

  get url(): string {
    return this.backend.url;
  }

  get token(): string {
    return this.backend.token;
  }

  get gateway(): RemoteGateway {
    assert.ok(this.remote, 'the gateway of the fixture instance is listening');
    return this.remote;
  }

  owner(path: string, method?: string, body?: unknown) {
    return this.backend.owner(path, method, body);
  }

  async call(path: string, method = 'GET', body?: unknown): Promise<{ status: number; value: any }> {
    const response = await fetch(this.url + path, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    try {
      return { status: response.status, value: text ? JSON.parse(text) : null };
    } catch {
      return { status: response.status, value: text };
    }
  }

  async restart(): Promise<void> {
    await this.remote?.close();
    this.local = undefined;
    await this.backendProcess?.stop();
    this.keys = this.keyStore();
    await this.startBackend();
    await this.listen();
  }

  async stop(): Promise<void> {
    await this.remote?.close();
    const tls = this.tls;
    if (tls)
      await new Promise<void>((resolve) => {
        tls.close(() => resolve());
        tls.closeAllConnections();
      });
    await this.backendProcess?.stop();
  }

  private keyStore(): InstanceKeyStore {
    return new InstanceKeyStore(() => join(this.directory, 'instance-key.enc'), this.options.encryption);
  }

  private async startBackend(): Promise<void> {
    const { root, scratch, label } = this.options;
    this.backendProcess = await startBackend({
      root,
      directory: this.directory,
      label,
      keys: () => this.keys,
      args: ['--require', join(scratch, 'lookup.cjs')],
      env: { NODE_EXTRA_CA_CERTS: join(scratch, 'cert.pem') },
    });
    const identity = await this.backend.owner('/api/instance');
    if (this.identity) assert.equal(identity.instanceId, this.identity);
    this.identity = identity.instanceId;
  }

  private async serve(): Promise<void> {
    const { scratch, label } = this.options;
    const tls = createTlsServer(
      { key: await readFile(join(scratch, 'key.pem')), cert: await readFile(join(scratch, 'cert.pem')) },
      (req, res) => {
        const local = this.local;
        if (!local) {
          res.writeHead(503).end();
          return;
        }
        const upstream = request(
          { hostname: '127.0.0.1', port: local.port, path: req.url, method: req.method, headers: req.headers },
          (response) => {
            res.writeHead(response.statusCode ?? 502, response.headers);
            response.pipe(res);
          },
        );
        upstream.on('error', () => res.destroy());
        res.once('close', () => upstream.destroy());
        req.pipe(upstream);
      },
    );
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
    this.tls = tls as unknown as Server;
    this.address = `https://${label.toLowerCase()}.fixture.ts.net:${(tls.address() as { port: number }).port}`;
  }

  private async listen(): Promise<void> {
    const connection = () => ({ url: this.backend.url, token: this.backend.token });
    this.stores ??= new RemoteAccessStores(connection);
    this.remote = new RemoteGateway({
      rendererRoot: join(this.options.root, 'dist/apps/renderer/browser'),
      publicOrigin: this.address,
      backend: connection,
      grants: this.stores.grants,
      cookieScope: this.stores.cookieScope,
    });
    this.local = new URL(await this.remote.listen());
    await this.stores.published(this.address);
  }
}
