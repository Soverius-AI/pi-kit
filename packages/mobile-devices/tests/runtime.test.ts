import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MobileDevicesRuntime, type RuntimeManifest, type RuntimePackage } from '../lib/runtime.js';
import { Tarball, type TarballFile } from './fixtures/tarball.js';

class Registry {
  static readonly ORIGIN = 'https://registry.npmjs.org/';
  private readonly archives = new Map<string, Uint8Array>();
  readonly requested: string[] = [];
  readonly root = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-devices-runtime-'));
  readonly assets = path.join(this.root, 'assets');
  readonly packages: RuntimePackage[] = [];

  constructor() {
    fs.mkdirSync(this.assets, { recursive: true });
    fs.cpSync(
      path.resolve(import.meta.dirname, '../runtime/better-sqlite3'),
      path.join(this.assets, 'better-sqlite3'),
      {
        recursive: true,
      },
    );
  }

  publish(location: string, files: TarballFile[], extra: Partial<RuntimePackage> = {}): RuntimePackage {
    const archive = Tarball.pack(files);
    const url = `${Registry.ORIGIN}${location}.tgz`;
    this.archives.set(url, archive);
    const entry = {
      path: location,
      url,
      integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
      ...extra,
    };
    this.packages.push(entry);
    return entry;
  }

  runtime(executables: string[] = [], platform: NodeJS.Platform = 'darwin'): MobileDevicesRuntime {
    const manifest: RuntimeManifest = {
      version: '9.9.9',
      shims: ['better-sqlite3'],
      executables,
      packages: this.packages,
    };
    fs.writeFileSync(path.join(this.assets, 'manifest.json'), JSON.stringify(manifest));
    return new MobileDevicesRuntime({
      root: path.join(this.root, 'runtime'),
      assets: this.assets,
      platform,
      arch: 'arm64',
      fetch: async (url) => {
        this.requested.push(url);
        const archive = this.archives.get(url);
        return archive ? new Response(Buffer.from(archive)) : new Response('missing', { status: 404 });
      },
    });
  }

  dispose(): void {
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

test('the pinned packages are unpacked, shimmed and marked installed', async (context) => {
  const registry = new Registry();
  context.after(() => registry.dispose());
  registry.publish('node_modules/@scope/relay', [
    { path: 'package/package.json', data: '{"name":"@scope/relay"}' },
    { path: 'package/dist/index.js', data: 'export const relay = true;' },
  ]);
  registry.publish('node_modules/agent', [{ path: 'package/bin/helper', data: 'helper' }]);
  registry.publish('node_modules/a/node_modules/b', [{ path: 'package/index.js', data: 'nested' }]);
  registry.publish('node_modules/windows-only', [{ path: 'package/index.js', data: 'x' }], { os: ['win32'] });
  registry.publish('node_modules/intel-only', [{ path: 'package/index.js', data: 'x' }], { cpu: ['x64'] });
  const runtime = registry.runtime(['node_modules/agent/bin/helper', 'node_modules/absent/bin/tool']);
  const progress: string[] = [];
  assert.equal(await runtime.installed(), false);
  await runtime.install((step) => progress.push(`${step.done}/${step.total}`));
  const directory = await runtime.directory();
  assert.equal(directory, path.join(registry.root, 'runtime', '9.9.9'));
  assert.equal(await runtime.installed(), true);
  assert.equal(
    fs.readFileSync(path.join(directory, 'node_modules/@scope/relay/dist/index.js'), 'utf8'),
    'export const relay = true;',
  );
  assert.equal(fs.readFileSync(path.join(directory, 'node_modules/a/node_modules/b/index.js'), 'utf8'), 'nested');
  assert.equal(fs.existsSync(path.join(directory, 'node_modules/windows-only')), false);
  assert.equal(fs.existsSync(path.join(directory, 'node_modules/intel-only')), false);
  assert.ok(fs.existsSync(path.join(directory, 'node_modules/better-sqlite3/index.cjs')));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(directory, 'node_modules/better-sqlite3/package.json'), 'utf8')).main,
    'index.cjs',
  );
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')).type, 'module');
  if (process.platform !== 'win32')
    assert.equal(fs.statSync(path.join(directory, 'node_modules/agent/bin/helper')).mode & 0o111, 0o111);
  assert.deepEqual(progress.sort(), ['1/3', '2/3', '3/3']);
  const before = registry.requested.length;
  await runtime.install();
  assert.equal(registry.requested.length, before);
  await runtime.remove();
  assert.equal(await runtime.installed(), false);
});

test('a package that does not match its pinned integrity stops the install and leaves nothing behind', async (context) => {
  const registry = new Registry();
  context.after(() => registry.dispose());
  registry.publish('node_modules/good', [{ path: 'package/index.js', data: 'good' }]);
  const tampered = registry.publish('node_modules/tampered', [{ path: 'package/index.js', data: 'bad' }]);
  tampered.integrity = `sha512-${createHash('sha512').update('something else').digest('base64')}`;
  const runtime = registry.runtime();
  await assert.rejects(runtime.install(), { code: 'refused', message: /tampered does not match its pinned integrity/ });
  assert.equal(await runtime.installed(), false);
  assert.deepEqual(
    fs.existsSync(path.join(registry.root, 'runtime')) ? fs.readdirSync(path.join(registry.root, 'runtime')) : [],
    [],
  );
});

test('only sha512 integrity and the pinned registry are accepted', async (context) => {
  const registry = new Registry();
  context.after(() => registry.dispose());
  const weak = registry.publish('node_modules/weak', [{ path: 'package/index.js', data: 'x' }]);
  weak.integrity = 'sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=';
  await assert.rejects(registry.runtime().install(), { code: 'refused', message: /no sha512 integrity/ });
  registry.packages.length = 0;
  const elsewhere = registry.publish('node_modules/elsewhere', [{ path: 'package/index.js', data: 'x' }]);
  elsewhere.url = 'https://example.com/elsewhere.tgz';
  await assert.rejects(registry.runtime().install(), { code: 'refused', message: /not served by/ });
  registry.packages.length = 0;
  registry.publish('../outside', [{ path: 'package/index.js', data: 'x' }]);
  await assert.rejects(registry.runtime().install(), { code: 'refused', message: /leaves the runtime folder/ });
  assert.deepEqual(registry.requested, []);
});

test('a download that fails is reported as unavailable', async (context) => {
  const registry = new Registry();
  context.after(() => registry.dispose());
  const missing = registry.publish('node_modules/missing', [{ path: 'package/index.js', data: 'x' }]);
  missing.url = `${Registry.ORIGIN}gone.tgz`;
  await assert.rejects(registry.runtime().install(), { code: 'unavailable', message: /HTTP 404/ });
});

test('the shipped manifest pins every package to the npm registry with sha512', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '../runtime/manifest.json'), 'utf8'),
  ) as RuntimeManifest;
  for (const name of ['relay', 'ios-agent', 'android-agent', 'agent-core', 'protocol']) {
    const entry = manifest.packages.find((candidate) => candidate.path === `node_modules/@tapflowio/${name}`);
    assert.equal(entry?.url, `${MobileDevicesRuntime.REGISTRY}@tapflowio/${name}/-/${name}-${manifest.version}.tgz`);
  }
  for (const entry of manifest.packages) {
    assert.ok(entry.url.startsWith(MobileDevicesRuntime.REGISTRY), entry.path);
    assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]+=*$/, entry.path);
  }
  assert.equal(
    manifest.packages.some((entry) => entry.path === 'node_modules/better-sqlite3'),
    false,
  );
  assert.deepEqual(manifest.shims, ['better-sqlite3']);
  assert.deepEqual(manifest.packages.find((entry) => entry.path === 'node_modules/@tapflowio/ios-agent')?.os, [
    'darwin',
  ]);
  for (const executable of manifest.executables)
    assert.ok(
      manifest.packages.some((entry) => executable.startsWith(`${entry.path}/`)),
      executable,
    );
});
