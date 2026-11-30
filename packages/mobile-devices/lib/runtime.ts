import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MobileDevicesError } from './protocol.js';
import { TarReader } from './tar-reader.js';

export interface RuntimePackage {
  path: string;
  url: string;
  integrity: string;
  os?: string[];
  cpu?: string[];
}

export interface RuntimeManifest {
  version: string;
  shims: string[];
  executables: string[];
  packages: RuntimePackage[];
}

export interface RuntimeProgress {
  done: number;
  total: number;
  package: string;
}

export interface MobileDevicesRuntimeOptions {
  root: string;
  assets?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  registry?: string;
  concurrency?: number;
  fetch?: (url: string, init: { signal?: AbortSignal }) => Promise<Response>;
}

export class MobileDevicesRuntime {
  static readonly REGISTRY = 'https://registry.npmjs.org/';
  private static readonly MARKER = 'installed.json';
  private static readonly DOWNLOADS_AT_ONCE = 6;
  private readonly root: string;
  private readonly assets: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly registry: string;
  private readonly concurrency: number;
  private readonly fetch: (url: string, init: { signal?: AbortSignal }) => Promise<Response>;
  private loaded: RuntimeManifest | undefined;
  private installing: Promise<void> | undefined;

  constructor(options: MobileDevicesRuntimeOptions) {
    this.root = options.root;
    this.assets = options.assets ?? fileURLToPath(new URL('./runtime/', import.meta.url));
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.registry = options.registry ?? MobileDevicesRuntime.REGISTRY;
    this.concurrency = options.concurrency ?? MobileDevicesRuntime.DOWNLOADS_AT_ONCE;
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
  }

  async manifest(): Promise<RuntimeManifest> {
    this.loaded ??= JSON.parse(await fs.readFile(path.join(this.assets, 'manifest.json'), 'utf8')) as RuntimeManifest;
    return this.loaded;
  }

  async directory(): Promise<string> {
    return path.join(this.root, (await this.manifest()).version);
  }

  async installed(): Promise<boolean> {
    try {
      const marker = JSON.parse(
        await fs.readFile(path.join(await this.directory(), MobileDevicesRuntime.MARKER), 'utf8'),
      ) as { version?: string };
      return marker.version === (await this.manifest()).version;
    } catch {
      return false;
    }
  }

  install(onProgress?: (progress: RuntimeProgress) => void, signal?: AbortSignal): Promise<void> {
    this.installing ??= this.installFresh(onProgress, signal).finally(() => {
      this.installing = undefined;
    });
    return this.installing;
  }

  async remove(): Promise<void> {
    await fs.rm(this.root, { recursive: true, force: true });
  }

  private async installFresh(onProgress?: (progress: RuntimeProgress) => void, signal?: AbortSignal): Promise<void> {
    if (await this.installed()) return;
    const manifest = await this.manifest();
    const target = await this.directory();
    const staging = `${target}.partial`;
    await fs.rm(staging, { recursive: true, force: true });
    await fs.mkdir(staging, { recursive: true });
    try {
      await this.download(manifest, staging, onProgress, signal);
      await this.addShims(manifest, staging);
      await this.seal(manifest, staging);
      await fs.rm(target, { recursive: true, force: true });
      await fs.rename(staging, target);
    } catch (error) {
      await fs.rm(staging, { recursive: true, force: true });
      throw MobileDevicesError.from(error);
    }
  }

  private async download(
    manifest: RuntimeManifest,
    staging: string,
    onProgress?: (progress: RuntimeProgress) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const packages = manifest.packages.filter((entry) => this.applies(entry));
    const queue = [...packages];
    let done = 0;
    const worker = async (): Promise<void> => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        signal?.throwIfAborted();
        await this.unpack(entry, staging, signal);
        done += 1;
        onProgress?.({ done, total: packages.length, package: entry.path.replace(/^.*node_modules\//, '') });
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, packages.length) }, worker));
  }

  private async addShims(manifest: RuntimeManifest, staging: string): Promise<void> {
    for (const shim of manifest.shims) {
      const destination = path.join(staging, 'node_modules', shim);
      await fs.rm(destination, { recursive: true, force: true });
      await fs.cp(path.join(this.assets, shim), destination, { recursive: true });
      await fs.writeFile(
        path.join(destination, 'package.json'),
        `${JSON.stringify({ name: shim, version: '0.0.0-pi-kit', main: 'index.cjs' })}\n`,
      );
    }
  }

  private async seal(manifest: RuntimeManifest, staging: string): Promise<void> {
    for (const executable of manifest.executables) {
      await fs.chmod(path.join(staging, executable), 0o755).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await fs.writeFile(path.join(staging, 'package.json'), `${JSON.stringify({ private: true, type: 'module' })}\n`);
    await fs.writeFile(
      path.join(staging, MobileDevicesRuntime.MARKER),
      `${JSON.stringify({ version: manifest.version, installedAt: new Date().toISOString() })}\n`,
    );
  }

  private applies(entry: RuntimePackage): boolean {
    return (!entry.os || entry.os.includes(this.platform)) && (!entry.cpu || entry.cpu.includes(this.arch));
  }

  private async unpack(entry: RuntimePackage, staging: string, signal?: AbortSignal): Promise<void> {
    if (!entry.url.startsWith(this.registry))
      throw new MobileDevicesError('refused', `${entry.path} is not served by ${this.registry}.`);
    const destination = path.resolve(staging, entry.path);
    if (!destination.startsWith(`${path.resolve(staging)}${path.sep}`))
      throw new MobileDevicesError('refused', `${entry.path} leaves the runtime folder.`);
    const digest = this.digest(entry);
    let response: Response;
    try {
      response = await this.fetch(entry.url, signal ? { signal } : {});
    } catch (cause) {
      throw new MobileDevicesError('unavailable', `Could not download ${entry.path}.`, { cause });
    }
    if (!response.ok)
      throw new MobileDevicesError('unavailable', `Could not download ${entry.path}: HTTP ${response.status}.`);
    const archive = new Uint8Array(await response.arrayBuffer());
    if (createHash('sha512').update(archive).digest('base64') !== digest)
      throw new MobileDevicesError('refused', `${entry.path} does not match its pinned integrity.`);
    for (const file of TarReader.entries(archive)) {
      const location = path.join(destination, file.path);
      await fs.mkdir(path.dirname(location), { recursive: true });
      await fs.writeFile(location, file.data, { mode: file.executable ? 0o755 : 0o644 });
    }
  }

  private digest(entry: RuntimePackage): string {
    const separator = entry.integrity.indexOf('-');
    if (entry.integrity.slice(0, separator) !== 'sha512')
      throw new MobileDevicesError('refused', `${entry.path} has no sha512 integrity to check.`);
    return entry.integrity.slice(separator + 1);
  }
}
