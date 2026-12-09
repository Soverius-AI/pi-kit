import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startFakeModel, userTextOf } from '../../e2e/support/fake-model.mjs';
import { Git } from '../support/git.mjs';
import { GitHttpBackend } from '../support/git-http-backend.mjs';

const root = mkdtempSync(join(tmpdir(), 'runner-git-'));
const bare = join(root, 'test', 'tasks.git');
const outside = join(root, 'test', 'outside.git');
const source = join(root, 'source');
mkdirSync(bare, { recursive: true });
mkdirSync(outside);
mkdirSync(source);
Git.run(bare, 'init', '--bare', '--initial-branch=main');
Git.run(bare, 'config', 'http.receivepack', 'true');
Git.run(source, 'init', '--initial-branch=main');
writeFileSync(join(source, 'README.md'), 'Test repository\n');
Git.run(source, 'add', '.');
Git.run(
  source,
  '-c',
  'user.name=Fixture',
  '-c',
  'user.email=fixture@example.invalid',
  'commit',
  '-m',
  'Initial commit',
);
Git.run(source, 'push', bare, 'main');
const commit = Git.run(source, 'rev-parse', 'HEAD');
Git.run(outside, 'init', '--bare', '--initial-branch=main');
Git.run(source, 'push', outside, 'main');
Git.run(source, 'switch', '-c', 'alternate');
writeFileSync(join(source, 'alternate.txt'), 'A change outside the target branch.\n');
Git.run(source, 'add', '.');
Git.run(
  source,
  '-c',
  'user.name=Fixture',
  '-c',
  'user.email=fixture@example.invalid',
  'commit',
  '-m',
  'Alternate branch',
);
Git.run(source, 'push', bare, 'alternate');
const alternate = Git.run(source, 'rev-parse', 'HEAD');
const port = Number(process.env['FIXTURE_PORT']);
const key = process.env['FIXTURE_GITHUB_TOKEN'];
const readKey = process.env['FIXTURE_GIT_READ_TOKEN'];
const reads = { scoped: 0, outside: 0, outsideWithToken: 0 };
const pulls = new Map();
const model = await startFakeModel({
  answer: async (body) => {
    const prompt = userTextOf(body);
    if (prompt.includes('record a clarification') && !body.messages?.some((part) => part.role === 'tool'))
      return { toolCalls: [{ name: 'ask_user', arguments: { question: 'Which output format should be used?' } }] };
    if (prompt.includes('wait before editing') && !body.messages?.some((part) => part.role === 'tool'))
      await sleep(4500);
    if (body.messages?.some((part) => part.role === 'tool')) return 'I saved the fixture file and reviewed the change.';
    return {
      toolCalls: [
        { name: 'write', arguments: { path: 'runner-result.txt', content: 'Work from the enrolled pi-kit runner.\n' } },
      ],
    };
  },
});
const modelPort = new URL(model.url).port;

class RunnerGitFixture {
  static answer(response, value, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(value));
  }

  static async gitHttp(request, response, url) {
    const authorized = request.headers.authorization === Git.basicAuth(key);
    if (url.pathname.startsWith('/test/outside.git/')) {
      reads.outside++;
      if (request.headers.authorization === Git.basicAuth(readKey)) reads.outsideWithToken++;
    } else if (request.headers.authorization === Git.basicAuth(readKey)) {
      reads.scoped++;
    }
    if (
      (url.pathname.endsWith('/git-receive-pack') || url.searchParams.get('service') === 'git-receive-pack') &&
      !authorized
    ) {
      response.writeHead(401);
      response.end();
      return;
    }
    await GitHttpBackend.serve(request, response, { root, url, user: authorized ? 'fixture' : undefined });
  }
}

const server = createServer(
  { cert: readFileSync('/fixture/cert.pem'), key: readFileSync('/fixture/key.pem') },
  (request, response) => {
    void (async () => {
      const url = new URL(request.url, 'https://127.0.0.1');
      if (url.pathname === '/fixture/commit') return RunnerGitFixture.answer(response, { commit, alternate });
      if (url.pathname === '/fixture/publications')
        return RunnerGitFixture.answer(response, {
          count: pulls.size,
          created: [...pulls.values()],
          reads,
          branches: Git.run(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
        });
      if (url.pathname.startsWith('/model/')) {
        const proxy = httpRequest(
          {
            host: '127.0.0.1',
            port: modelPort,
            path: request.url.slice('/model'.length),
            headers: request.headers,
            method: request.method,
          },
          (upstream) => {
            response.writeHead(upstream.statusCode, upstream.headers);
            upstream.pipe(response);
          },
        );
        proxy.on('error', () => {
          if (!response.headersSent) response.writeHead(502);
          response.end();
        });
        request.pipe(proxy);
        return;
      }
      if (url.pathname === '/repos/test/tasks/pulls') {
        if (request.headers.authorization !== 'Bearer ' + key)
          return RunnerGitFixture.answer(response, { message: 'Unauthorized' }, 401);
        if (request.method === 'GET') {
          return RunnerGitFixture.answer(
            response,
            [...pulls.values()].filter((row) => url.searchParams.get('head') === 'test:' + row.head),
          );
        }
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (!/^pi-kit\/job-[\w-]+$/.test(body.head) || body.base !== 'main')
          return RunnerGitFixture.answer(response, {}, 422);
        const changed = Git.run(bare, 'show', `refs/heads/${body.head}:runner-result.txt`);
        if (pulls.has(body.head)) return RunnerGitFixture.answer(response, {}, 422);
        const row = { head: body.head, html_url: `https://127.0.0.1:${port}/test/tasks/pull/1`, changed };
        pulls.set(body.head, row);
        return RunnerGitFixture.answer(response, row, 201);
      }
      if (url.pathname.startsWith('/test/tasks.git/') || url.pathname.startsWith('/test/outside.git/'))
        return RunnerGitFixture.gitHttp(request, response, url);
      RunnerGitFixture.answer(response, {}, 404);
    })().catch(() => {
      if (!response.headersSent) RunnerGitFixture.answer(response, {}, 500);
      else response.end();
    });
  },
);
server.listen(port, '0.0.0.0');
process.on('SIGTERM', () => process.exit(0));
