import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

class RunnerNatives {
  static root = new URL('../../../', import.meta.url);
  static pins = RunnerNatives.json('infra/runner/natives/manifest.json').dependencies;
  static lock = RunnerNatives.json('infra/runner/natives/manifest-lock.json');

  static text(path) {
    return readFileSync(new URL(path, RunnerNatives.root), 'utf8');
  }

  static json(path) {
    return JSON.parse(RunnerNatives.text(path));
  }

  static workspaceVersions(name) {
    const direct = RunnerNatives.json('package.json').dependencies[name];
    if (direct) return [direct];
    const resolved = RunnerNatives.text('pnpm-lock.yaml').matchAll(/^ {2}'?([^\s'(]+)@(\d[^:('\s]*)[('\s:]/gm);
    return [...new Set([...resolved].filter(([, entry]) => entry === name).map(([, , version]) => version))];
  }
}

test('the runner image installs exactly the native packages the backend bundle leaves out', () => {
  const { nativePackages } = createRequire(import.meta.url)('../../../scripts/backend-runtime.cjs');
  assert.deepEqual(Object.keys(RunnerNatives.pins).sort(), [...nativePackages].sort());
});

test('each native package is pinned to the version the workspace resolves', () => {
  for (const [name, version] of Object.entries(RunnerNatives.pins))
    assert.deepEqual(RunnerNatives.workspaceVersions(name), [version], name);
});

test('the lockfile matches the pins and carries an integrity hash for every package', () => {
  const { packages } = RunnerNatives.lock;
  assert.deepEqual(packages[''].dependencies, RunnerNatives.pins);
  for (const [name, version] of Object.entries(RunnerNatives.pins))
    assert.equal(packages[`node_modules/${name}`]?.version, version, name);
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue;
    assert.match(entry.resolved ?? '', /^https:\/\/registry\.npmjs\.org\//, path);
    assert.match(entry.integrity ?? '', /^sha512-/, path);
  }
});
