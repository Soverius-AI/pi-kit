import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ModelRuntime, createLocalBashOperations } from '@earendil-works/pi-coding-agent';
import { freehandPrompt, localBash, runFreehand } from '../dist/index.js';

test(
  'Pi model transport sends the exact prompt and a single Bash tool to a local chat provider',
  { timeout: 15000 },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'freehand-model-')));
    const cwd = join(root, 'workspace');
    await mkdir(cwd);
    const sessionDir = join(root, 'session');
    const requests = [];
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body));
      const first = requests.length === 1;
      const delta = first
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'exec-1',
                type: 'function',
                function: { name: 'bash', arguments: JSON.stringify({ command: 'printf wire-ok' }) },
              },
            ],
          }
        : { role: 'assistant', content: 'finished' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const choice of [
        { delta, finish_reason: null },
        { delta: {}, finish_reason: first ? 'tool_calls' : 'stop' },
      ]) {
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'msg-' + requests.length,
              model: 'fake',
              object: 'chat.completion.chunk',
              choices: [{ ...choice, index: 0 }],
            }) +
            '\n\n',
        );
      }
      res.end('data: [DONE]\n\n');
    });
    t.after(async () => {
      server.close();
      server.closeAllConnections();
      await rm(root, { force: true, recursive: true });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const runtime = await ModelRuntime.create({
      authPath: join(root, 'auth.json'),
      modelsPath: null,
      modelsStorePath: join(root, 'models-store.json'),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    runtime.registerProvider('local-freehand-test', {
      apiKey: 'dummy',
      api: 'openai-completions',
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      models: [
        {
          id: 'fake',
          name: 'fake',
          reasoning: false,
          input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 8192,
          maxTokens: 512,
        },
      ],
    });
    const model = runtime.getModel('local-freehand-test', 'fake');
    assert.ok(model);
    const result = await runFreehand('perform test', {
      cwd,
      sessionDir,
      model,
      runtime,
      bash: localBash(createLocalBashOperations),
      maxTurns: 3,
    });
    assert.equal(result.text, 'finished');
    assert.equal(requests.length, 2);
    const expected = freehandPrompt(join(sessionDir, 'transcript.json').replaceAll('\\', '/'));
    for (const body of requests) {
      const systems = body.messages.filter((m) => m.role === 'system' || m.role === 'developer');
      assert.equal(systems.length, 1);
      assert.equal(systems[0].content, expected);
      assert.deepEqual(
        body.tools.map((t) => t.function.name),
        ['bash'],
      );
    }
    assert.match(JSON.stringify(requests[1].messages.find((m) => m.role === 'tool')), /wire-ok/);
  },
);
