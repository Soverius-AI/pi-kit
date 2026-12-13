import assert from 'node:assert/strict';
import { link, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { CostLimitError, runFreehand } from '../dist/index.js';
import { session, tool, say } from './fixture.mjs';

const checkpoint = async (options) => JSON.parse(await readFile(join(options.sessionDir, 'state.json'), 'utf8'));
const rejectedImage = JSON.stringify({
  items: [
    {
      role: 'user',
      timestamp: 0,
      content: [{ type: 'image', mimeType: 'image/png', data: 'YWJjZA==' }],
    },
  ],
});

test('an oversized edit after execution retains results and reopens without replay', async (t) => {
  const { options, requests, path, events } = await session(t, [tool('modify')], [say('done')], [say('resumed')]);
  let executions = 0;
  options.bash = {
    exec: async (_cmd, _cwd, { onData }) => {
      executions++;
      onData(Buffer.from('real output'));
      await truncate(path, 32 * 1024 * 1024 + 1);
      return { exitCode: 0 };
    },
  };
  await runFreehand('original', options);
  assert.equal((await checkpoint(options)).interrupted, false);
  assert.equal(events.filter((e) => e.status === 'invalid').length, 1);
  assert.equal((await runFreehand('resume', options)).text, 'resumed');
  assert.match(requests.at(-1).messages.find((m) => m.role === 'toolResult').content[0].text, /real output/);
  assert.equal(executions, 1);
});

test('a hardlinked edit is discarded while an unsafe state file still fails closed', async (t) => {
  const { options, path, requests } = await session(t, [say('one')], [say('two')]);
  await runFreehand('first', options);
  const old = await readFile(path);
  const other = path + '.backup';
  await link(path, other);
  await runFreehand('follow up', options);
  assert.deepEqual(await readFile(other), old);
  assert.match(requests.at(-1).messages.at(-2).content, /Invalid transcript/);
  await link(join(options.sessionDir, 'state.json'), path + '.state');
  await assert.rejects(runFreehand('unsafe', options), /private session file/);
});

test('rejected edit rolls back to accepted history and carries forward completed actions', async (t) => {
  const { options, requests, path, events } = await session(
    t,
    [tool('edit')],
    { status: 400, error: 'invalid image' },
    [say('restored')],
  );
  let executions = 0;
  options.bash = {
    exec: async (_cmd, _cwd, { onData }) => {
      executions++;
      await writeFile(path, rejectedImage);
      onData(Buffer.from('write succeeded'));
      return { exitCode: 0 };
    },
  };
  const result = await runFreehand('original goal', options);
  assert.equal(requests[1].messages[0].content[0].type, 'image');
  const restored = requests[2].messages;
  assert.equal(restored[0].content, 'original goal');
  assert.match(restored.find((m) => m.role === 'toolResult').content[0].text, /write succeeded/);
  assert.match(restored.at(-1).content, /Restored/);
  assert.equal(executions, 1);
  assert.equal(events.filter((e) => e.status === 'reverted').length, 1);
  assert.equal(result.meter.turn, 2);
  assert.equal((await checkpoint(options)).fallback, undefined);
});

test('rollback survives a model settings failure and a fresh invocation', async (t) => {
  const { options, path, requests } = await session(
    t,
    [say('prior reply')],
    { status: 400, error: 'reasoning_effort not supported' },
    { status: 422, error: 'input[0].content invalid type' },
    [say('recovered')],
  );
  await runFreehand('initial', options);
  await writeFile(path, rejectedImage);
  await assert.rejects(runFreehand('new goal', options), /reasoning_effort/);
  assert.ok((await checkpoint(options)).fallback);
  await runFreehand('continue', options);
  const data = JSON.stringify(requests.at(-1).messages);
  for (const s of ['initial', 'prior reply', 'new goal', 'continue']) assert.ok(data.includes(s));
  assert.ok(!data.includes('YWJjZA=='));
});

test('a provider rejecting previously accepted media triggers one repair', async (t) => {
  const { options, path, requests } = await session(
    t,
    [say('before')],
    [say('accepted')],
    { status: 400, error: 'invalid image' },
    [say('ok')],
  );
  await runFreehand('first', options);
  await writeFile(path, rejectedImage);
  await runFreehand('view', options);
  await runFreehand('next', options);
  assert.match(JSON.stringify(requests.at(-1).messages), /image rejected by provider/);
  assert.equal(requests.length, 4);
});

test('on restart the last completed result and the exact uncertain call survive together', async (t) => {
  const { options, path, requests } = await session(
    t,
    [tool('first', '1'), tool('second', '2')],
    [say('done')],
    [say('restarted')],
  );
  let saved, prior;
  const statePath = join(options.sessionDir, 'state.json');
  const seen = [];
  options.bash = {
    exec: async (cmd, _cwd, { onData }) => {
      seen.push(cmd);
      if (cmd === 'second') {
        saved = await readFile(statePath);
        prior = await readFile(path);
      }
      onData(Buffer.from(cmd + ' completed'));
      return { exitCode: 0 };
    },
  };
  await runFreehand('original', options);
  await writeFile(statePath, saved);
  await writeFile(path, prior);
  await runFreehand('review', options);
  assert.deepEqual(seen, ['first', 'second']);
  const items = requests.at(-1).messages;
  const results = items.filter((m) => m.role === 'toolResult');
  assert.match(results[0].content[0].text, /first completed/);
  assert.equal(results[1].isError, true);
  assert.equal(items.find((m) => m.role === 'assistant').content[1].arguments.command, 'second');
});

test('a crash between renames restores the newer checkpoint even if working memory is gone', async (t) => {
  const { options, path, requests } = await session(t, [say('one')], [say('two')], [say('three')]);
  await runFreehand('first', options);
  const { items } = await checkpoint(options);
  await writeFile(path, JSON.stringify({ items: items.slice(0, 1) }));
  await runFreehand('next', options);
  assert.equal(requests.at(-1).messages[1].content[0].text, 'one');
  await rm(path);
  await runFreehand('next again', options);
  assert.match(JSON.stringify(requests.at(-1).messages), /two/);
});

test('billable truncated and duplicate requests count without dispatching tools', async (t) => {
  const { options, requests } = await session(
    t,
    { content: [tool('cut')], stopReason: 'length' },
    [say('ok')],
    [tool('dup'), tool('dup')],
  );
  let executions = 0;
  options.bash = {
    exec: async () => {
      executions++;
      return { exitCode: 0 };
    },
  };
  const result = await runFreehand('go', options);
  assert.equal(result.meter.costUsd, 0.04);
  assert.match(requests[1].messages.at(-1).content, /cut off/);
  await assert.rejects(runFreehand('again', { ...options, maxTurns: 1 }), /turn limit/);
  assert.equal((await checkpoint(options)).meter.costUsd, 0.06);
  assert.equal(executions, 0);
});

test('the per-session cost limit survives reopening and counts empty responses', async (t) => {
  const { options, requests } = await session(t, [], [say('never')]);
  options.maxCostUsd = 0.02;
  await assert.rejects(runFreehand('go', options), CostLimitError);
  await assert.rejects(runFreehand('again', options), CostLimitError);
  assert.equal(requests.length, 1);
  assert.equal((await checkpoint(options)).meter.turn, 1);
});

test('empty responses retry at most twice and add no synthetic assistant history', async (t) => {
  const { options, requests, events } = await session(t, [], [say(' ')], [say('ok')], [], [], []);
  const result = await runFreehand('go', options);
  assert.equal(result.text, 'ok');
  assert.equal(result.meter.turn, 3);
  assert.deepEqual(requests[0].messages, requests[2].messages);
  assert.equal(events.filter((e) => e.type === 'retry').length, 2);
  await assert.rejects(runFreehand('again', options), /no assistant text/);
  assert.equal(requests.length, 6);
});

test('bounded retries distinguish requests and partial streams and never repeat completed commands', async (t) => {
  const { options, requests, events } = await session(
    t,
    [tool('once')],
    { status: 503, error: 'busy' },
    { delta: 'stale text', error: 'connection reset' },
    [say('recovered')],
  );
  let executions = 0;
  options.bash = {
    exec: async () => {
      executions++;
      return { exitCode: 0 };
    },
  };
  const result = await runFreehand('go', { ...options, requestMaxRetries: 1, streamMaxRetries: 1 });
  assert.equal(executions, 1);
  assert.equal(result.text, 'recovered');
  assert.deepEqual(requests[1].messages, requests[3].messages);
  assert.deepEqual(
    events.filter((e) => e.type === 'retry').map((e) => [e.reason, e.discardText]),
    [
      ['request', false],
      ['stream', true],
    ],
  );
});

test('backoff honors the total wait budget, the retry ceiling and cancellation', async (t) => {
  const { options, requests } = await session(
    t,
    { status: 429, error: 'slow', headers: { 'retry-after': '60' } },
    { status: 500, error: 'busy' },
    { status: 500, error: 'still busy' },
    { status: 503, error: 'again' },
  );
  await assert.rejects(runFreehand('go', { ...options, retryBudgetMs: 20 }), /slow/);
  await assert.rejects(runFreehand('next', { ...options, requestMaxRetries: 1 }), /still busy/);
  const ac = new AbortController();
  await assert.rejects(
    runFreehand('stop', {
      ...options,
      retryDelayMs: 10000,
      signal: ac.signal,
      onEvent: (e) => {
        if (e.type === 'retry') ac.abort();
      },
    }),
    { name: 'AbortError' },
  );
  assert.equal(requests.length, 4);
});

test('older checkpoints upgrade their counters and retain earlier context and elapsed time', async (t) => {
  const { options, requests } = await session(t, [say('answer')], [say('again')]);
  await runFreehand('legacy', options);
  const state = await checkpoint(options);
  for (const key of ['modelCalls', 'toolCalls', 'cacheWrite', 'costKnown']) delete state.meter[key];
  delete state.startedAt;
  delete state.measuredPrefix;
  state.meter.elapsedMs = 60000;
  await writeFile(join(options.sessionDir, 'state.json'), JSON.stringify(state));
  const result = await runFreehand('follow up', options);
  assert.equal(result.meter.modelCalls, 2);
  assert.ok(result.meter.elapsedMs >= 60000);
  assert.equal(requests[1].messages[0].content, 'legacy');
});

test('host prices account separately for cached input and cache writes', async (t) => {
  const { options } = await session(t, [say('answer')]);
  const { meter } = await runFreehand('cost', {
    ...options,
    pricingPerToken: { input: 0.01, output: 0.02, cacheRead: 0.001, cacheWrite: 0.005 },
  });
  assert.equal(meter.costUsd, 0.167);
  assert.equal(meter.cacheWrite, 1);
  assert.equal(meter.context, 11);
});

test('refused completions count but never authorize a call', async (t) => {
  const { options, events } = await session(t, { content: [tool('no')], rawStopReason: 'refusal' });
  await assert.rejects(runFreehand('try', options), /refused/);
  assert.equal(
    events.some((e) => e.type === 'tool_start'),
    false,
  );
  assert.equal((await checkpoint(options)).meter.costUsd, 0.02);
});

test('a stream error carrying usage is metered before retry', async (t) => {
  const { options } = await session(
    t,
    {
      status: 503,
      error: 'busy',
      usage: {
        input: 11,
        cacheRead: 0,
        cacheWrite: 0,
        output: 1,
        totalTokens: 12,
        cost: { input: 0.02, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.03 },
      },
    },
    [say('answer')],
  );
  const { meter } = await runFreehand('usage', options);
  assert.equal(meter.costUsd, 0.05);
  assert.equal(meter.modelCalls, 2);
  assert.equal(meter.turn, 1);
});

test('transient file locks during checkpoint replacement are retried', async (t) => {
  const { default: fs } = await import('node:fs/promises');
  const { syncBuiltinESMExports } = await import('node:module');
  const { options, path } = await session(t, [say('ok')]);
  const rename = fs.rename;
  const failures = ['EPERM', 'EACCES', 'EBUSY'];
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === path && failures.length)
      throw Object.assign(new Error('temporarily locked'), { code: failures.shift() });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await runFreehand('retry', options)).text, 'ok');
    assert.equal(failures.length, 0);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('queued instructions are delivered once, after paired results and before the next request', async (t) => {
  const { options, requests } = await session(t, [tool('work')], [say('acknowledged')], [say('done')]);
  const pending = [];
  options.takePending = () => pending.splice(0);
  options.bash = {
    exec: async () => {
      pending.push('additional direction');
      return { exitCode: 0 };
    },
  };
  await runFreehand('start', options);
  assert.equal(requests[1].messages.at(-1).content, 'additional direction');
  assert.equal(requests[1].messages.at(-3).role, 'toolResult');
  await runFreehand('resume', options);
  assert.equal(requests[2].messages.filter((m) => m.content === 'additional direction').length, 1);
});

test('a user message over the transcript limit cannot replace a working checkpoint', async (t) => {
  const { options, requests } = await session(t, [say('prior reply')], [say('continued')]);
  await runFreehand('original', options);
  const old = await checkpoint(options);
  await assert.rejects(runFreehand('a'.repeat(32 * 1024 * 1024), options), /exceeds 32 MiB/);
  assert.deepEqual(await checkpoint(options), old);
  await runFreehand('recover', options);
  assert.equal(requests[1].messages[0].content, 'original');
});
