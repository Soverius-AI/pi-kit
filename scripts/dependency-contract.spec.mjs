import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

const require = createRequire(import.meta.url);

test('the SDKs share the upgraded AG-UI transport', () => {
  for (const name of ['@copilotkit/angular', '@copilotkit/core', '@copilotkit/runtime']) {
    const sdkRequire = createRequire(require.resolve(name));
    assert.equal(sdkRequire.resolve('@ag-ui/client'), require.resolve('@ag-ui/client'), name);
  }
});

test('CopilotKit keeps local agents over the agents runtime discovery reports, in both builds', () => {
  const entry = require.resolve('@copilotkit/core');
  for (const path of [entry, entry.replace(/\.cjs$/, '.mjs')]) {
    const source = readFileSync(path, 'utf8');
    assert.ok(!/\.\.\.this\.localAgents,\s*\.\.\.this\.remoteAgents/.test(source), path);
    assert.ok(/\.\.\.this\.remoteAgents,\s*\.\.\.this\.localAgents/.test(source), path);
  }
});

test('AG-UI retains the enlarged SSE and protobuf limits in both builds', () => {
  const entry = require.resolve('@ag-ui/client');
  for (const path of [entry, entry.replace(/index\.js$/, 'index.mjs')]) {
    const source = readFileSync(path, 'utf8');
    assert.equal(source.match(/512\*1024\*1024/g)?.length, 2, path);
    assert.ok(!source.includes('10*1024*1024'), path);
  }
});

test('the SDKs resolve the same Zod 4 package as the application', () => {
  const root = require.resolve('zod');
  assert.equal(z.core.version.major, 4);
  for (const name of [
    '@copilotkit/angular',
    '@copilotkit/core',
    '@copilotkit/runtime',
    '@ag-ui/client',
    '@ag-ui/core',
    '@ag-ui/proto',
    'zod-to-json-schema',
  ]) {
    assert.equal(createRequire(require.resolve(name)).resolve('zod'), root, `${name} must share the application's Zod`);
  }
});

test('legacy converter entry points preserve Zod 4 property validation', () => {
  const result = zodToJsonSchema(z.object({ name: z.string(), count: z.number().min(1) }));
  assert.equal(result.properties.name.type, 'string');
  assert.equal(result.properties.count.minimum, 1);
  assert.deepEqual(result.required, ['name', 'count']);
});

test('CopilotKit references local math fonts instead of embedding their bytes in JavaScript', () => {
  const source = readFileSync(require.resolve('@copilotkit/angular'), 'utf8');
  assert.ok(!source.includes('data:font/'));
  assert.ok(source.includes('/assets/katex/fonts/KaTeX_Main-Regular.woff2'));
});

test('native async SQLite remains pinned and outside the CJS backend bundle', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.dependencies['@appthreat/sqlite3'], '9.1.0');
  const runtime = require('./backend-runtime.cjs');
  assert.ok(runtime.nativePackages.includes('@appthreat/sqlite3'));
  for (const name of ['better-sqlite3', 'better-sqlite3-multiple-ciphers']) {
    assert.equal(manifest.dependencies[name], undefined, `${name} must not be a runtime dependency`);
    assert.ok(!runtime.nativePackages.includes(name), `${name} must not be staged`);
  }
  const project = JSON.parse(readFileSync(new URL('../apps/backend-runtime/project.json', import.meta.url), 'utf8'));
  const native = project.targets['bundle-natives'].options;
  assert.ok(![native.main, ...native.additionalEntryPoints].some((path) => path.includes('@appthreat/sqlite3')));
  for (const name of runtime.packageCopyClosure)
    assert.ok(
      native.assets.some((asset) => asset.input === `node_modules/${name}` && asset.output === name),
      name,
    );
  assert.equal(JSON.parse(readFileSync(require.resolve('@appthreat/sqlite3/package.json'), 'utf8')).type, 'module');
});
