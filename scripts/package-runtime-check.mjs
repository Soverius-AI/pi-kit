// Run against the installed artifact with Electron as Node. No workspace
// node_modules may be needed by these Nx/esbuild outputs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

// The smoke runner supplies its timeout in milliseconds when testing a translated build.
const [backend, icon, translatedTimeout] = process.argv.slice(2);
const sandboxDir = join(backend, 'packages/pi-sandbox/dist');
assert.ok(
  !/(?:from\s*|import\s*\(\s*)["']@anthropic-ai\/sandbox-runtime/.test(
    readFileSync(join(sandboxDir, 'supervisor.js'), 'utf8'),
  ),
  'SRT must be bundled into the sandbox supervisor, not imported',
);
const helpers = {
  darwin: ['java-proxy-agent/srt-proxy-agent.jar', 'ripgrep/rg'],
  linux: ['java-proxy-agent/srt-proxy-agent.jar', 'ripgrep/rg', `seccomp/${process.arch}/apply-seccomp`],
  // MXC needs no SRT helper; its own binaries are a runtime native (scripts/natives.mjs).
  win32: ['ripgrep/rg.exe'],
}[process.platform];
assert.deepEqual(
  (existsSync(join(sandboxDir, 'vendor'))
    ? readdirSync(join(sandboxDir, 'vendor'), { recursive: true, withFileTypes: true })
    : []
  )
    .filter((entry) => entry.isFile())
    .map((entry) => relative(join(sandboxDir, 'vendor'), join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort(),
  helpers,
  'The sandbox must ship exactly the SRT helpers of this target',
);
const sandboxModule = (file) => import(pathToFileURL(join(sandboxDir, file)).href);
assert.equal(typeof (await sandboxModule('core.js')).Sandbox.create, 'function');
assert.equal(typeof (await sandboxModule('pi.js')).PiSandbox.toolDefinitions, 'function');
assert.equal(typeof (await sandboxModule('durable.js')).DurableSandbox.environment, 'function');
await (await sandboxModule('durable-worker.js')).DurableWorkerHandler.create(backend).close();
console.log(`sandbox: bundled SRT and the ${process.platform}-${process.arch} helpers OK`);

const piDir = join(backend, 'assets/pi');
const load = (path) => import(pathToFileURL(join(piDir, 'dist', path)).href);
const manifest = JSON.parse(readFileSync(join(piDir, 'package.json'), 'utf8'));
assert.ok(
  !existsSync(join(backend, 'node_modules/@earendil-works/pi-coding-agent')),
  'Pi must be built, not copied into node_modules',
);
for (const entry of [manifest.bin.pi, manifest.exports['./rpc-entry'].import]) {
  const version = execFileSync(process.execPath, [join(piDir, entry), '--version'], {
    encoding: 'utf8',
    timeout: Number(translatedTimeout ?? 15_000),
  });
  assert.equal(version.trim(), manifest.version);
}
console.log('built Pi CLI and RPC entrypoints: version OK');

const pi = await load('index.js');
pi.initTheme('dark', false);
assert.equal(pi.VERSION, manifest.version);
assert.equal(typeof pi.createAgentSession, 'function');
await load('mcp.js');
console.log('Pi SDK, theme and MCP bundle: imports OK');

const resized = await pi.resizeImage(readFileSync(icon), 'image/png', { maxWidth: 32, maxHeight: 32 });
assert.ok(resized?.wasResized && resized.width <= 32 && resized.height <= 32);
console.log('image worker + packaged Photon WASM: resize OK');

const { CodemodeSandbox, getCodemodeWorkerSpecifier, getQuickJSWasmPath } = await load('codemode.js');
const sandbox = new CodemodeSandbox({
  workerUrl: getCodemodeWorkerSpecifier(),
  wasm: WebAssembly.compile(readFileSync(getQuickJSWasmPath())),
});
try {
  const result = await sandbox.execute('text(6 * 7)', { timeoutMs: Number(translatedTimeout ?? 5000) });
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(
    result.output.some((item) => item.type === 'text' && item.text === '42'),
    JSON.stringify(result),
  );
  console.log('codemode worker + packaged QuickJS WASM: execution OK');
} finally {
  await sandbox.close();
}

const needleDir = join(backend, 'assets/needle');
const needle = await import(pathToFileURL(join(needleDir, 'dist/index.js')).href);
assert.equal(typeof needle.createWhistle, 'function');
assert.ok(existsSync(join(needleDir, 'vendor/needle.wasm')));
const { default: createNeedleWasm } = await import(pathToFileURL(join(needleDir, 'vendor/needle.cjs')).href);
const engine = await createNeedleWasm({ wasmBinary: readFileSync(join(needleDir, 'vendor/needle.wasm')) });
assert.equal(typeof engine._needle_init, 'function');
// A missing model must be reported by the working worker, not a module/asset
// resolution failure. No model or WASM downloads are allowed by this check.
await assert.rejects(needle.createWhistle({ modelPath: join(backend, 'missing-smoke-model.cact') }), /Model not found/);
console.log('audio worker + packaged Needle WASM: available without downloading the engine');
