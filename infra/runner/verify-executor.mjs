import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const workspace = mkdtempSync(join(tmpdir(), 'pikit-executor-test-'));
try {
  mkdirSync(join(workspace, 'checkout'));
  const backend = join(workspace, 'backend.mjs');
  writeFileSync(
    backend,
    `
    import { createServer } from 'node:http';
    createServer((request, response) => {
      if (request.url === '/api/health') {
        response.end('ready');
        return;
      }
      request.resume();
      setTimeout(() => {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({
          status: 'succeeded', report: 'Received the delayed result', diff: '', check: 'passed', logs: []
        }));
      }, 400);
    }).listen(Number(process.env.PI_KIT_PORT), '127.0.0.1');
  `,
  );
  const fetchDeadline = join(workspace, 'fetch-deadline.mjs');
  writeFileSync(
    fetchDeadline,
    `
    const ordinaryFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      if (new URL(url).pathname !== '/api/runner-work') return ordinaryFetch(url, options);
      return ordinaryFetch(url, { ...options, signal: AbortSignal.any([options.signal, AbortSignal.timeout(100)]) });
    };
  `,
  );
  writeFileSync(
    join(workspace, 'work.json'),
    JSON.stringify({
      repository: 'https://example.invalid/team/project.git',
      commit: 'a'.repeat(40),
      branch: 'main',
      title: 'Verify the execution deadline',
      instruction: 'Return the fixture result.',
      keys: {},
      requiredSkills: [],
    }),
  );
  execFileSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(fetchDeadline).href,
      resolve('dist/apps/remote-runner/main.cjs'),
      'execute',
      '--workspace',
      workspace,
      '--backend',
      backend,
    ],
    { timeout: 10000, stdio: 'inherit' },
  );
  assert.equal(JSON.parse(readFileSync(join(workspace, 'result.json'), 'utf8')).report, 'Received the delayed result');
  console.info('Verified the isolated executor can wait beyond the simulated fetch response deadline.');
} finally {
  rmSync(workspace, { force: true, recursive: true });
}
