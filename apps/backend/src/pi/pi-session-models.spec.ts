import { sessionFixture } from './pi-session.testing';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, it } from 'vitest';
import { PiSessionService } from './pi-session.service';

let base: string;
let agent: string;
let sessions: PiSessionService;
let threadId: string;
const settings = (enabledModels: string[]) => ({ defaultProvider: 'fixture', defaultModel: 'plain', enabledModels });

beforeEach(async () => {
  const fixture = sessionFixture();
  ({ base, agent, sessions, id: threadId } = fixture);
  fixture.configure(
    {
      fixture: {
        baseUrl: 'http://127.0.0.1:1/v1',
        api: 'openai-completions',
        apiKey: 'fixture',
        models: [
          { id: 'plain', name: 'Plain', reasoning: false, contextWindow: 8192 },
          { id: 'reasoning', name: 'Reasoning', reasoning: true, contextWindow: 32768 },
          { id: 'backup', name: 'Backup', reasoning: false, contextWindow: 16384 },
        ],
      },
    },
    settings(['fixture/plain', 'fixture/reasoning']),
  );
  await sessions.open(threadId, { cwd: base });
});

it('keeps auto-compaction local to the thread across model changes, picker reloads and reopening', async () => {
  const other = randomUUID();
  await sessions.open(other, { cwd: base });
  const inherited = sessions.stats(other).compactionThreshold;
  await sessions.setCompactionPercent(threadId, 75);
  await sessions.models(threadId);
  expect(sessions.stats(threadId)).toMatchObject({ compactionThreshold: 6144, compactionPercent: 75 });
  expect(sessions.stats(other).compactionThreshold).toBe(inherited);
  await sessions.setModel(threadId, { provider: 'fixture', modelId: 'reasoning' });
  expect(sessions.stats(threadId).compactionThreshold).toBe(24576);
  expect(JSON.parse(readFileSync(join(agent, 'settings.json'), 'utf8')).compaction).toBeUndefined();
  sessions.dispose(threadId);
  await sessions.open(threadId, { cwd: base, compactionPercent: 75 });
  expect(sessions.stats(threadId)).toMatchObject({ contextWindow: 8192, compactionThreshold: 6144 });
  await sessions.setCompactionPercent(threadId, null);
  expect(sessions.stats(threadId).compactionPercent).toBeUndefined();
  expect(sessions.stats(threadId).compactionThreshold).toBe(0);
});

it('refreshes persisted model pins for the picker and keyboard cycling in an open session', async () => {
  const initial = await sessions.models(threadId);
  expect(initial.current).toEqual({ provider: 'fixture', id: 'plain' });
  expect(initial.pinned.map((model) => model.id)).toEqual(['plain', 'reasoning']);
  expect(initial.models.find((model) => model.id === 'plain')).toMatchObject({
    default: true,
    pinned: true,
    levels: ['off'],
  });
  await sessions.cycle(threadId, { target: 'model' });
  expect(sessions.stats(threadId).model?.id).toBe('reasoning');
  writeFileSync(join(agent, 'settings.json'), JSON.stringify(settings(['fixture/reasoning', 'fixture/backup'])));
  const updated = await sessions.models(threadId);
  expect(updated.pinned.map((model) => model.id)).toEqual(['reasoning', 'backup']);
  expect(updated.models.find((model) => model.id === 'plain')?.pinned).toBeUndefined();
  await sessions.cycle(threadId, { target: 'model' });
  expect(sessions.stats(threadId).model?.id).toBe('backup');
});

it('selects a model and effort, preserves them on an invalid selection, and resolves context windows', async () => {
  await sessions.setModel(threadId, { provider: 'fixture', modelId: 'reasoning', thinkingLevel: 'medium' });
  expect(sessions.stats(threadId)).toMatchObject({
    model: { id: 'reasoning' },
    thinkingLevel: 'medium',
    contextWindow: 32768,
  });
  const choices = await sessions.models(threadId);
  expect(choices.thinkingLevels).toContain('medium');
  expect(choices.models.find((model) => model.id === 'reasoning')?.levels).toContain('medium');
  await expect(sessions.setModel(threadId, { provider: 'fixture', modelId: 'missing' })).rejects.toThrow(
    'Unknown model fixture/missing',
  );
  expect(sessions.stats(threadId)).toMatchObject({ model: { id: 'reasoning' }, thinkingLevel: 'medium' });
  expect(sessions.contextWindowLookup(threadId)('fixture', 'plain')).toBe(8192);
  expect(await sessions.modelWindow('fixture', 'reasoning')).toBe(32768);
  expect(await sessions.modelWindow('fixture', 'missing')).toBeUndefined();
});

it('opens imported history with the configured model and estimates context without inventing token usage', async () => {
  const imported = await sessions.importHistory(
    base,
    'Imported conversation',
    [
      { role: 'user', text: 'A substantial original question '.repeat(100), timestamp: 1 },
      { role: 'assistant', text: 'An original answer '.repeat(100), timestamp: 2 },
    ],
    {},
    join(base, 'imported'),
  );
  await sessions.open(imported.id, { cwd: base, sessionPath: imported.path });
  expect(sessions.stats(imported.id)).toMatchObject({ model: { provider: 'fixture', id: 'plain' }, cost: 0 });
  expect(sessions.stats(imported.id).contextTokens).toBeGreaterThan(0);
  expect(sessions.contextShare(imported.id)).toBeGreaterThan(0);
});
