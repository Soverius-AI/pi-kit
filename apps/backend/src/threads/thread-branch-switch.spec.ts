import '../app/telemetry-off';
import { RedactionService } from '../db/redaction.service';
import { MetaRepository } from '../db/meta.repository';
import { LogCompactor } from '../agui/log-compactor';
import { sessionMtime } from './session-files';
import { mkdirSync, renameSync, unlinkSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { EventType, type BaseEvent, type Message } from '@ag-ui/core';
import { firstValueFrom, Subject, toArray } from 'rxjs';
import { siblingTurns } from '@pi-kit/protocol';
import { messagesSnapshot } from '@pi-kit/pi-adapter';
import { beforeEach, expect, it, vi } from 'vitest';
import { barrier, acpHarness, type EngineHost, piHarness, setupEngineHost } from '../agui/testing/engine-host.testing';
import * as loader from '../pi/load-pi';
import { createSession, readTree, nameSession } from '../pi/session-files';
import { anchorPiHistory, inactivePaths } from './branched-history';
import { failImportCommit, importedConversation } from './pi-import.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../agui/testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
});

const switchTo = (harness: typeof piHarness | typeof acpHarness) => host.threads.patch(host.threadId, { harness });

const prompts = (paths: Message[][]) =>
  paths
    .map((path) =>
      path
        .filter((m) => m.role === 'user')
        .map((m) => m.content)
        .join(' '),
    )
    .sort();

const saved = async () => prompts(await host.rows.branchPaths(host.threadId));

/** The prompts of every path in a Pi session file. */
const native = async (file: string) => prompts(inactivePaths((await readTree(file)).entries, [], new Map()));

/** Send `text` before or after the turn that shows `preview`, as the desktop does. */
async function branch(text: string, cut: 'before' | 'after', preview: string) {
  const tree = await host.tree.tree(host.threadId);
  const turnId = tree.rows.find((row) => row.kind === 'turn' && row.preview === preview)!.id;
  const events = await host.run(text, {
    forwardedProps: { piKitBranch: { turnId, cut, expectedRevision: tree.revision } },
  });
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
}

/** A, B and C written to Pi, then parked. Returns the session file. */
async function parked() {
  for (const text of ['A', 'B', 'C']) await host.run(text);
  const file = (await switchTo(piHarness)).sessionPath!;
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C']);
  await switchTo(acpHarness);
  expect(await saved()).toEqual([]);
  return file;
}

it.each(['prefix', 'original'])('keeps an ACP replacement whose ID reuses the %s of an imported ID', async (kind) => {
  await host.run('A');
  const first = (await host.threads.transcript(host.threadId)).find((m) => m.role === 'user')!;
  await switchTo(piHarness);
  await switchTo(acpHarness);
  const tree = await host.tree.tree(host.threadId);
  const turnId = tree.rows.find((r) => r.preview === 'A')!.id;
  const id = kind === 'prefix' ? turnId + ':copy' : first.id;
  const events = await host.run('replacement', {
    messages: [{ role: 'user', id, content: 'replacement' }],
    forwardedProps: { piKitBranch: { turnId, cut: 'before', expectedRevision: tree.revision } },
  });
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  await switchTo(piHarness);
  expect(await host.turnTexts()).toEqual(['replacement']);
  await switchTo(acpHarness);
  expect(await saved()).toEqual(['A']);
});

it('preserves sibling order when an older path is active during import', async () => {
  await host.run('A');
  await host.run('B');
  await branch('C', 'before', 'B');
  await branch('D', 'before', 'C');
  const tree = await host.tree.tree(host.threadId);
  await host.tree.navigate(host.threadId, tree.rows.find((r) => r.preview === 'B')!.id, {
    expectedRevision: tree.revision,
  });
  for (const harness of [piHarness, acpHarness]) {
    await switchTo(harness);
    const { rows } = await host.tree.tree(host.threadId);
    const first = rows.find((r) => r.preview === 'B')!;
    expect(
      siblingTurns(rows)
        .get(first.id)
        ?.siblings.map((r) => r.preview),
    ).toEqual(['B', 'C', 'D']);
  }
});

it('clears the previous reply in the sidebar when selecting an unanswered path', async () => {
  const { threadId } = host;
  await host.log.append(threadId, null, messagesSnapshot([{ id: 'old', role: 'user', content: 'unanswered' }]));
  await branch('answered', 'before', 'unanswered');
  expect((await host.rows.get(threadId))?.lastLine).toContain('answered');
  const { revision } = await host.tree.tree(threadId);
  await host.tree.navigate(threadId, 'old', { expectedRevision: revision });
  expect(await host.rows.get(threadId)).toMatchObject({ lastLine: null, messageCount: 1 });
});

it('only rewrites the one parked path that changed', async () => {
  await host.run('A');
  await branch('B', 'before', 'A');
  const db = host.db.db;
  await db.exec('CREATE TABLE writes (op TEXT)');
  for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
    await db.exec(
      `CREATE TRIGGER count_${op} AFTER ${op} ON thread_paths BEGIN INSERT INTO writes VALUES ('${op}'); END`,
    );
  }
  await branch('C', 'before', 'B');
  await branch('D', 'after', 'C');
  const tree = await host.tree.tree(host.threadId);
  await host.tree.navigate(host.threadId, tree.rows.find((r) => r.preview === 'A')!.id, {
    expectedRevision: tree.revision,
  });
  expect(await db.prepare('SELECT op FROM writes ORDER BY rowid').all()).toEqual([{ op: 'INSERT' }, { op: 'UPDATE' }]);
  expect(await saved()).toEqual(['B', 'C D']);
});

it('only rebuilds a missing Pi file after confirmation, keeping the active path and its siblings', async () => {
  const file = await parked();
  await branch('D', 'before', 'C');
  unlinkSync(file);
  await expect(switchTo(piHarness)).rejects.toMatchObject({ status: 410 });
  expect(await host.turnTexts()).toEqual(['A', 'B', 'D']);
  expect(await saved()).toEqual(['A B C']);
  const rebuilt = await host.threads.patch(host.threadId, { harness: piHarness, recoverMissingPi: true });
  expect(await native(rebuilt.sessionPath!)).toEqual(['A B C', 'A B D']);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'D']);
});

it('does not rebuild a parked file when its folder is unavailable', async () => {
  const folder = dirname(await parked());
  renameSync(folder, folder + '.offline');
  try {
    await expect(
      host.threads.patch(host.threadId, { harness: piHarness, recoverMissingPi: true }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await host.turnTexts()).toEqual(['A', 'B', 'C']);
  } finally {
    renameSync(folder + '.offline', folder);
  }
});

it('blocks tree edits during prompt preparation', async () => {
  await host.run('A');
  await switchTo(piHarness);
  const { threadId } = host;
  const tree = await host.tree.tree(threadId);
  const turnId = tree.rows.find((r) => r.preview === 'A')!.id;
  const request = host.request('change', {
    forwardedProps: { piKitBranch: { turnId, cut: 'before', expectedRevision: tree.revision } },
  });
  const ready = barrier(),
    stream = new Subject<BaseEvent>();
  request.agent = {
    run: () => {
      ready.resolve();
      return stream;
    },
  } as never;
  const run = firstValueFrom(host.runner.run(request).pipe(toArray()));
  await ready.promise;
  try {
    await expect(host.threads.editNativeTree(threadId, async () => undefined)).rejects.toMatchObject({ status: 409 });
  } finally {
    stream.complete();
    await run;
  }
});

it('prevents Pi from admitting a prompt while a native tree move is in progress', async () => {
  await switchTo(piHarness);
  vi.spyOn(host.threads, 'openSession').mockResolvedValue({} as never);
  const release = barrier();
  const editing = host.threads.editNativeTree(host.threadId, () => release.promise);
  try {
    await expect(host.run('busy')).rejects.toMatchObject({ status: 409 });
  } finally {
    release.resolve();
    await editing;
  }
});

it('will not discard a divergent transcript when the saved sibling is missing', async () => {
  const file = await parked();
  const before = readFileSync(file, 'utf8');
  const messages = await host.threads.transcript(host.threadId);
  await host.log.append(
    host.threadId,
    null,
    messagesSnapshot(
      messages.map((m) => (m.role === 'user' && m.content === 'C' ? { ...m, id: 'other-id', content: 'D' } : m)),
    ),
  );
  await expect(switchTo(piHarness)).rejects.toThrow(/do not match/);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'D']);
}, 20000);

it('keeps both paths of a same-length divergence across Pi and back', async () => {
  const file = await parked();
  const before = readFileSync(file, 'utf8');
  await branch('D', 'after', 'B');
  expect(await host.turnTexts()).toEqual(['A', 'B', 'D']);
  expect(await saved()).toEqual(['A B C']);

  expect((await switchTo(piHarness)).sessionPath).toBe(file);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'D']);
  expect(readFileSync(file, 'utf8').startsWith(before)).toBe(true);
  expect(await native(file)).toEqual(['A B C', 'A B D']);
  // The shared prefix is one set of entries, not a copy per path.
  const { entries } = await readTree(file);
  expect(entries.filter((entry) => entry.type === 'message')).toHaveLength(8);
  expect(await saved()).toEqual([]);

  await switchTo(acpHarness);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'D']);
  expect(await saved()).toEqual(['A B C']);
}, 20000);

it('imports every sibling of a thread that never used Pi, also when the first commit fails', async () => {
  await host.run('A');
  await host.run('B');
  await branch('X', 'before', 'A');
  await branch('Y', 'after', 'X');
  await branch('Z', 'after', 'X');
  const paths = await saved();
  expect(paths).toEqual(['A B', 'X Y']);

  const folder = dirname((await createSession(host.cwd, host.threadId)).path);
  mkdirSync(folder, { recursive: true });
  const files = () => readdirSync(folder).filter((name) => name.endsWith('.jsonl'));
  await failImportCommit(host, () => files().length === 1);
  expect(await saved()).toEqual(paths);

  const file = (await switchTo(piHarness)).sessionPath!;
  expect(files()).toHaveLength(1);
  expect(await native(file)).toEqual(['A B', 'X Y', 'X Z']);
  expect(await host.turnTexts()).toEqual(['X', 'Z']);
  expect(await saved()).toEqual([]);
}, 20000);

it('saves native Pi forks with their tool cards when another engine takes over', async () => {
  const file = await importedConversation(host);
  const manager = (await loader.loadPi()).SessionManager.open(file);
  manager.resetLeaf();
  manager.appendMessage({ role: 'user', content: 'other', timestamp: Date.now() });
  const before = readFileSync(file, 'utf8');

  await switchTo(acpHarness);
  expect(await host.turnTexts()).toEqual(['other']);
  expect(await saved()).toEqual(['check']);
  expect(JSON.stringify(await host.rows.branchPaths(host.threadId))).toContain('test-ok');

  await switchTo(piHarness);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(await host.turnTexts()).toEqual(['other']);
  await switchTo(acpHarness);
  expect(JSON.stringify(await host.rows.branchPaths(host.threadId))).toContain('test-ok');
}, 20000);

it('opens Pi on an active path that ends before the last entry of the file', async () => {
  const file = await parked();
  const full = await host.threads.transcript(host.threadId);
  const second = full.findIndex((m) => m.role === 'user' && m.content === 'B');
  await host.log.append(host.threadId, null, messagesSnapshot(full.slice(0, second)));
  vi.spyOn(host.rows, 'branchPaths').mockResolvedValueOnce([full]);
  await switchTo(piHarness);
  expect(await host.turnTexts()).toEqual(['A']);
  expect(await native(file)).toEqual(['A B C']);
}, 20000);

it('refuses the switch and keeps every path if the parked file no longer matches', async () => {
  const file = await parked();
  await branch('D', 'after', 'B');
  const before = readFileSync(file, 'utf8');
  const edited = before.replace('"answer B"', '"rewritten"');
  expect(edited).not.toBe(before);
  writeFileSync(file, edited);
  await expect(switchTo(piHarness)).rejects.toThrow(/do not match/);
  await expect(host.threads.patch(host.threadId, { harness: piHarness, recoverMissingPi: true })).rejects.toThrow(
    /do not match/,
  );
  expect(readFileSync(file, 'utf8')).toBe(edited);
  expect((await host.rows.get(host.threadId))?.harness).toEqual(acpHarness);
  expect(await saved()).toEqual(['A B C']);

  writeFileSync(file, before);
  await switchTo(piHarness);
  expect(await native(file)).toEqual(['A B C', 'A B D']);
}, 20000);

it('restores a sibling after compaction and restart without dispatch, and continues it in a fresh session', async () => {
  for (const text of ['A', 'B', 'C']) await host.run(text);
  await branch('D', 'after', 'B');
  const id = host.threadId;
  const before = await host.tree.tree(id);
  expect(before).toMatchObject({ branchMode: 'portable', turns: 4, forks: 1 });
  const old = before.rows.find((row) => row.preview === 'C')!;
  expect(old.onActivePath).toBe(false);
  const siblings = siblingTurns(before.rows).get(old.id)!;
  expect(siblings.index).toBe(0);
  expect(siblings.siblings.map((row) => row.preview)).toEqual(['C', 'D']);
  await new LogCompactor(host.log, { maxRows: 1, keepRuns: 1 }).compact(id);
  await host.runner.onModuleDestroy();
  await host.start();
  expect(await host.tree.tree(id)).toEqual(before);
  const prompts = () => host.wire().filter((m) => m.method === 'session/prompt');
  await host.tree.navigate(id, old.id, { expectedRevision: before.revision });
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C']);
  expect(await saved()).toEqual(['A B D']);
  const restored = await host.tree.tree(id);
  expect(siblingTurns(restored.rows).get(old.id)?.index).toBe(0);
  expect(siblingTurns(restored.rows).get(old.id)?.siblings[1].preview).toBe('D');
  expect(prompts()).toHaveLength(4);
  await expect(host.tree.navigate(id, before.leafRowId, { expectedRevision: before.revision })).rejects.toMatchObject({
    status: 409,
  });
  await host.run('E');
  const text = prompts().at(-1).params.prompt[0].text;
  expect(text).toContain('answer C');
  expect(text).not.toContain('answer D');
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C', 'E']);
  await host.threads.remove(id);
  expect(await saved()).toEqual([]);
}, 20000);

it('retries an outline read across an engine change', async () => {
  await host.run('A');
  const paused = barrier(),
    release = barrier();
  const original = host.threads.transcript.bind(host.threads);
  vi.spyOn(host.threads, 'transcript').mockImplementationOnce(async (id) => {
    paused.resolve();
    await release.promise;
    return original(id);
  });
  const result = host.tree.tree(host.threadId);
  await paused.promise;
  await switchTo(piHarness);
  release.resolve();
  expect(await result).toMatchObject({ branchMode: 'native', turns: 1 });
}, 20000);

it('renames a closed Pi thread at the selected leaf', async () => {
  const id = host.threadId;
  await host.run('A');
  await host.run('B');
  const file = (await switchTo(piHarness)).sessionPath!;
  const tree = await host.tree.tree(id);
  const a = tree.rows.find((r) => r.kind === 'turn' && r.preview === 'A')!;
  await host.rows.setLeaf(id, a.endId, sessionMtime(file));
  Object.assign(host.pi, {
    setName: (_id: string, path: string, title: string, hint?: string) => nameSession(path, title, hint),
    treeSource: (_id: string, path: string, hint?: string) => readTree(path, hint),
  });
  await host.threads.patch(id, { title: 'renamed' });
  expect((await host.tree.tree(id)).rows.find((r) => r.preview === 'B')?.onActivePath).toBe(false);
  expect(await host.turnTexts()).toEqual(['A']);
}, 20000);

it.each([
  ['an anchored', true],
  ['an older', false],
])(
  'round-trips %s Pi binding with custom masking, hiding the original from ACP',
  async (_kind, anchored) => {
    await host.run('hi');
    const file = (await switchTo(piHarness)).sessionPath!;
    const manager = (await loader.loadPi()).SessionManager.open(file);
    manager.appendMessage({ role: 'user', content: 'secretmarker1234', timestamp: Date.now() });
    const redaction = new RedactionService(new MetaRepository(host.db), host.rows);
    const policy = { offFor: [], patterns: [{ name: 'project', regex: 'secretmarker\\d+' }] };
    await redaction.save(policy);
    Object.assign(host.threads, { redaction });
    Object.assign(host.log, { redaction });
    await switchTo(acpHarness);
    // The migration adds a nullable anchor. Older bindings have none.
    if (!anchored)
      await host.db.db.prepare('UPDATE threads SET parked_pi_anchor = NULL WHERE id = ?').run(host.threadId);
    const row = (await host.rows.get(host.threadId))!;
    expect(!!row.piAnchor).toBe(anchored);
    const before = await host.turnTexts();

    expect(JSON.stringify(before)).toContain('[redacted');
    await host.run('continue');
    expect(JSON.stringify(host.wire())).not.toContain('secretmarker1234');
    if (!anchored) {
      // Without the folder's masking, or with another original behind the mask, the entry stays unverified.
      await redaction.save({ ...policy, offFor: [row.cwd] });
      await expect(switchTo(piHarness)).rejects.toThrow(/do not match/);
      await redaction.save(policy);
      const original = readFileSync(file, 'utf8');
      const edited = original.replace('secretmarker1234', 'secretmarker5678');
      writeFileSync(file, edited);
      await expect(switchTo(piHarness)).rejects.toThrow(/do not match/);
      expect(readFileSync(file, 'utf8')).toBe(edited);
      writeFileSync(file, original);
    }
    expect((await switchTo(piHarness)).sessionPath).toBe(file);
    expect(await host.turnTexts()).toEqual([...before, 'continue']);
  },
  20000,
);
it('hands a conversation over 256 KiB to another engine whole', async () => {
  await host.run('hi');
  const file = (await switchTo(piHarness)).sessionPath!;
  const manager = (await loader.loadPi()).SessionManager.open(file);
  const long = 'x'.repeat(262145);
  manager.appendMessage({ role: 'user', content: long, timestamp: Date.now() });
  await switchTo(acpHarness);
  expect((await host.rows.get(host.threadId))?.parkedSessionPath).toBe(file);
  expect((await host.run('next')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  const sent = host.wire().filter((m) => m.method === 'session/prompt');
  expect(sent).toHaveLength(2);
  expect(sent[1].params.prompt[0].text).toContain(long);
}, 20000);
it('refuses to select oversized saved context while keeping an earlier cut usable', async () => {
  const id = host.threadId;
  await host.run('hi');
  const file = (await switchTo(piHarness)).sessionPath!;
  const manager = (await loader.loadPi()).SessionManager.open(file);
  const parent = manager.getLeafId()!;
  const target = manager.appendMessage({ role: 'user', content: 'x'.repeat(262145), timestamp: Date.now() });
  manager.branch(parent);
  manager.appendMessage({ role: 'user', content: 'small', timestamp: Date.now() });
  await switchTo(acpHarness);
  const tree = await host.tree.tree(id);
  await expect(host.tree.navigate(id, target, { expectedRevision: tree.revision })).rejects.toThrow(/too large/);
  expect(await host.turnTexts()).toEqual(['hi', 'small']);
  await host.run('smaller', {
    forwardedProps: { piKitBranch: { turnId: target, cut: 'before', expectedRevision: tree.revision } },
  });
  expect(await host.turnTexts()).toEqual(['hi', 'smaller']);
}, 20000);

it('returns to the selected Pi path without discarding a sibling appended while parked', async () => {
  const file = await parked();
  const manager = (await loader.loadPi()).SessionManager.open(file);
  manager.resetLeaf();
  manager.appendMessage({ role: 'user', content: 'external', timestamp: Date.now() });
  await switchTo(piHarness);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C']);
  expect(await native(file)).toEqual(['A B C', 'external']);
}, 20000);

it('continues an image-only Pi root in place without sending the image to ACP', async () => {
  await host.run('hi');
  const file = (await switchTo(piHarness)).sessionPath!;
  const manager = (await loader.loadPi()).SessionManager.open(file);
  manager.resetLeaf();
  const image = manager.appendMessage({
    role: 'user',
    content: [{ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' }],
    timestamp: Date.now(),
  });
  await switchTo(acpHarness);
  await host.run('next');
  expect(JSON.stringify(host.wire())).not.toContain('aW1hZ2U=');
  const shown = await host.turnTexts();
  expect(shown).toHaveLength(2);

  await switchTo(piHarness);
  expect(await host.turnTexts()).toEqual(shown);
  const { entries } = await readTree(file);
  const next = entries.find((entry) => (entry['message'] as { content?: unknown } | undefined)?.content === 'next');
  // Only the import marker sits between the image and its continuation.
  expect(entries.find((entry) => entry.id === next?.parentId)?.parentId).toBe(image);
}, 20000);

it('returns to a Pi leaf that is a shell command next to a sibling', async () => {
  const file = await parked();
  await switchTo(piHarness);
  const manager = (await loader.loadPi()).SessionManager.open(file);
  const end = manager.getLeafId()!;
  manager.appendMessage({ role: 'user', content: 'other', timestamp: Date.now() });
  manager.branch(end);
  const command = manager.appendMessage({
    role: 'bashExecution',
    command: 'ls',
    output: 'a.txt',
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: Date.now(),
  });
  const before = readFileSync(file, 'utf8');
  await switchTo(acpHarness);
  await switchTo(piHarness);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect((await host.rows.get(host.threadId))?.leafId).toBe(command);
}, 20000);

it('shares a new prefix behind the parked path, also when the first commit fails', async () => {
  const file = await parked();
  const before = readFileSync(file, 'utf8');
  await branch('X', 'after', 'C');
  await branch('Y', 'after', 'X');
  await branch('Z', 'before', 'Y');
  await failImportCommit(host, () => readFileSync(file, 'utf8') !== before);
  const published = readFileSync(file, 'utf8');
  await switchTo(piHarness);
  expect(readFileSync(file, 'utf8')).toBe(published);
  expect(await native(file)).toEqual(['A B C X Y', 'A B C X Z']);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C', 'X', 'Z']);
  expect((await readTree(file)).entries.filter((entry) => entry.type === 'message')).toHaveLength(12);
}, 20000);

it('does not anchor a Pi draft that has settings but no file', () => {
  expect(anchorPiHistory([{ type: 'model_change', id: 'm1', parentId: null }], [])).toBeUndefined();
});

it('rejects a missing parked path even when another sibling is just as long', async () => {
  const file = await parked();
  const prior = readFileSync(file, 'utf8');
  await branch('D', 'after', 'B');
  await switchTo(piHarness);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'D']);
  const oldD = (await host.tree.tree(host.threadId)).rows.find((row) => row.preview === 'D')!.id;
  await switchTo(acpHarness);
  expect(await saved()).toEqual(['A B C']);
  writeFileSync(file, prior);
  await expect(switchTo(piHarness)).rejects.toThrow(/do not match/);
  expect(readFileSync(file, 'utf8')).toBe(prior);
  expect(await saved()).toEqual(['A B C']);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'D']);
  const newD = (await host.tree.tree(host.threadId)).rows.find((row) => row.preview === 'D')!.id;
  expect(newD).toEqual(oldD);
}, 20000);
it('rejects an intervening user entry when reattaching a parked native path', async () => {
  const file = await parked();
  const all = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  const c = all.find((e) => e.type === 'message' && e.message.content === 'C');
  expect(c).toBeDefined();
  const insert = { ...c, id: '1d203040', message: { ...c.message, content: 'external' } };
  c.parentId = insert.id;
  all.splice(all.indexOf(c), 0, insert);
  writeFileSync(file, all.map((x) => JSON.stringify(x)).join('\n') + '\n');
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C']);
  await host.run('E');
  const changed = readFileSync(file, 'utf8');
  await expect(switchTo(piHarness)).rejects.toThrow(/do not match/);
  expect(readFileSync(file, 'utf8')).toBe(changed);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C', 'E']);
}, 20000);

/** `parked()` under a binding from before anchors: a count, which includes a prompt X that Pi never wrote. */
async function parkedBeforeAnchors(logged: 'failed run' | 'snapshot') {
  const file = await parked();
  const id = host.threadId;
  const prompt: Message = { id: 'client-x', role: 'user', content: 'X' };
  if (logged === 'failed run') {
    // The run failed while Pi was opening, so it left its start and no snapshot of the session.
    await host.log.beginRun(id, 'failed-open');
    await host.log.appendMany(id, 'failed-open', [
      { type: EventType.RUN_STARTED, threadId: id, runId: 'failed-open', input: { messages: [prompt] } },
      { type: EventType.RUN_ERROR, message: 'Pi did not open.' },
    ] as BaseEvent[]);
    await host.log.endRun('failed-open', 'error');
  } else await host.log.append(id, null, messagesSnapshot([...(await host.threads.transcript(id)), prompt]));
  await host.db.db
    .prepare('UPDATE threads SET parked_pi_anchor = NULL, pi_history_count = pi_history_count + 1 WHERE id = ?')
    .run(id);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C', 'X']);
  return file;
}

it('returns an older binding to Pi when its count includes a prompt whose run failed before Pi opened', async () => {
  const file = await parkedBeforeAnchors('failed run');
  const before = readFileSync(file, 'utf8');
  await host.run('Y');
  expect((await switchTo(piHarness)).sessionPath).toBe(file);
  expect(readFileSync(file, 'utf8').startsWith(before)).toBe(true);
  // The prompt is written once, behind the path Pi was parked on.
  expect(await native(file)).toEqual(['A B C X Y']);
  expect(await host.turnTexts()).toEqual(['A', 'B', 'C', 'X', 'Y']);
  expect(await saved()).toEqual([]);
}, 20000);

it.each([
  ['a turn no failed run accounts for', 'snapshot', false],
  ['a prompt the file may hold a copy of', 'failed run', true],
] as const)(
  'still refuses an older binding that counts %s',
  async (_kind, logged, copy) => {
    const file = await parkedBeforeAnchors(logged);
    if (copy) {
      const manager = (await loader.loadPi()).SessionManager.open(file);
      manager.appendMessage({ role: 'user', content: 'X', timestamp: Date.now() });
    }
    const before = readFileSync(file, 'utf8');
    await expect(switchTo(piHarness)).rejects.toThrow(/do not match/);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await host.turnTexts()).toEqual(['A', 'B', 'C', 'X']);
  },
  20000,
);
