import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { runFreehand, CostLimitError, ContextLimitError } from '../dist/index.js';
import { session, tool, say } from './fixture.mjs';

const settings = { enabled: true, thresholdTokens: 200, keepRecentTokens: 1 };
const long = 'Earlier details. '.repeat(160);
const old = { content: [say('earlier response')], inputTokens: 680 };
const overflow = { error: 'context_length_exceeded', status: 400 };

test('rolling summaries archive earlier history, keep recent messages and meter the isolated call', async (t) => {
  const { options, requests, events } = await session(t, old, [say('short summary')], [say('reply')]);
  await runFreehand(long, options);
  const result = await runFreehand('new goal', { ...options, compaction: settings });
  assert.equal(result.text, 'reply');
  assert.equal(result.meter.turn, 2);
  assert.equal(result.meter.modelCalls, 3);
  assert.equal(result.meter.costUsd, 0.06);
  assert.equal(requests[1].tools.length, 0);
  assert.notEqual(requests[1].systemPrompt, requests[0].systemPrompt);
  assert.equal(requests[2].systemPrompt, requests[0].systemPrompt);
  assert.match(requests[2].messages[0].content, /short summary/);
  assert.equal(requests[2].messages.at(-1).content, 'new goal');
  assert.ok(!JSON.stringify(requests[2].messages).includes(long));
  assert.deepEqual(
    events.filter((e) => e.type === 'text').map((e) => e.delta),
    ['earlier response', 'reply'],
  );
  const { archive } = events.find((e) => e.status === 'complete');
  assert.equal(JSON.parse(await readFile(archive, 'utf8')).items[0].content, long);
});

test('one emergency summary on a real overflow diagnostic even with proactive compaction off', async (t) => {
  const { options, requests, events } = await session(t, old, overflow, [say('compressed')], [say('next')]);
  await runFreehand(long, options);
  const result = await runFreehand('continue', options);
  assert.equal(result.text, 'next');
  assert.equal(requests.length, 4);
  assert.equal(requests[2].tools.length, 0);
  assert.equal(requests[3].messages.at(-1).content, 'continue');
  assert.equal(events.find((e) => e.status === 'complete').reason, 'overflow');
});

test('near-window fallback keeps a full assistant/tool batch and its order', async (t) => {
  const { options, requests, events } = await session(
    t,
    { content: [tool('run', 'a'), tool('check', 'b')], inputTokens: 1950 },
    [say('context')],
    [say('done')],
  );
  options.model = { ...options.model, contextWindow: 4096, maxTokens: 512 };
  options.compaction = { keepRecentTokens: 1 };
  options.bash = { exec: async () => ({ exitCode: 0 }) };
  await runFreehand('a'.repeat(7800), options);
  assert.equal(events.find((e) => e.status === 'complete').reason, 'fallback');
  const batch = requests[2].messages;
  assert.deepEqual(
    batch.map((m) => m.role),
    ['user', 'assistant', 'toolResult', 'toolResult', 'user'],
  );
  assert.deepEqual(
    batch.slice(2, 4).map((m) => m.toolCallId),
    ['a', 'b'],
  );
});

test('tool calls in summaries are inert and cannot replace the original history', async (t) => {
  const { options, requests, events } = await session(t, old, [tool('never')], [say('safe')]);
  await runFreehand(long, options);
  await runFreehand('next', { ...options, compaction: settings });
  assert.equal(requests.at(-1).messages[0].content, long);
  assert.equal(
    events.some((e) => e.type === 'tool_start'),
    false,
  );
  assert.ok(events.some((e) => e.status === 'failed'));
});

test('an edit arriving during a summary wins over the obsolete summary', async (t) => {
  const { options, requests, path, events } = await session(
    t,
    old,
    async () => {
      await writeFile(path, JSON.stringify({ items: [{ role: 'user', content: 'newest edit', timestamp: 0 }] }));
      return [say('obsolete summary')];
    },
    [say('safe')],
  );
  await runFreehand(long, options);
  await runFreehand('next', { ...options, compaction: settings });
  assert.equal(requests.at(-1).messages[0].content, 'newest edit');
  assert.ok(events.some((e) => e.status === 'changed'));
});

test('summary cost can stop the run before the next task request', async (t) => {
  const { options, requests } = await session(t, old, [say('short')]);
  await runFreehand(long, options);
  await assert.rejects(runFreehand('next', { ...options, compaction: settings, maxCostUsd: 0.04 }), CostLimitError);
  assert.equal(requests.length, 2);
});

test('unrecoverable overflow is distinct from throttling and bounded', async (t) => {
  const { options, requests } = await session(t, overflow);
  await assert.rejects(runFreehand('only one message', options), ContextLimitError);
  assert.equal(requests.length, 1);
});

test('a provider rejection after compaction restores the complete original conversation', async (t) => {
  const { options, requests } = await session(t, old, [say('short')], { status: 400, error: 'invalid input' }, [
    say('works'),
  ]);
  await runFreehand(long, options);
  await runFreehand('continue', { ...options, compaction: settings });
  assert.equal(requests.at(-1).messages[0].content, long);
  assert.ok(requests.at(-1).messages.some((m) => m.content === 'continue'));
});
