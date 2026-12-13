import '../app/telemetry-off';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { createSession } from '../pi/session-files';
import { SessionIndex } from '../pi/session-index';
import * as loader from '../pi/load-pi';
import { barrier, type EngineHost, messages, piHarness, setupEngineHost } from '../agui/testing/engine-host.testing';
import { failedFirstImport, failImportCommit, scanDisk } from './pi-import.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../agui/testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
});

it('rebuilds tool display rows from a first Pi import published before a failed commit', async () => {
  host.threadId = (await host.createAcp()).id;
  await host.run('check');
  const sessions = dirname((await createSession(host.cwd, host.threadId)).path);
  mkdirSync(sessions, { recursive: true });
  const files = () => readdirSync(sessions).filter((file) => file.endsWith('.jsonl'));
  await failImportCommit(host, () => files().length === 1);
  expect((await host.rows.engineDisplay(host.threadId)).size).toBe(0);
  const published = join(sessions, files()[0]);
  const before = readFileSync(published, 'utf8');
  expect((await host.threads.patch(host.threadId, { harness: piHarness })).sessionPath).toBe(published);
  expect(readFileSync(published, 'utf8')).toBe(before);
  expect(before).not.toContain('test-ok');
  expect(files()).toHaveLength(1);
  expect(await host.turnTexts()).toEqual(['check']);
  expect((await host.rows.engineDisplay(host.threadId)).size).toBe(1);
  expect(
    messages(await host.replay()).filter((m) => m.role === 'tool' && JSON.stringify(m).includes('test-ok')),
  ).toHaveLength(1);
}, 20000);

it('does not reindex a deleted conversation after the first Pi import failed to commit', async () => {
  const path = await failedFirstImport(host);
  await host.threads.reconcile();
  expect((await host.rows.get(host.threadId))?.harness.kind).toBe('acp');
  await host.threads.remove(host.threadId);
  expect(readdirSync(dirname(path)).filter((f) => f.endsWith('.jsonl'))).toEqual([]);
  expect(await host.rows.pendingImport(host.threadId)).toBeUndefined();
  await host.threads.reconcile();
  expect(await host.rows.get(host.threadId)).toBeUndefined();
}, 20000);

it('ignores a scan of an uncommitted import that finishes after deletion', async () => {
  const path = await failedFirstImport(host);
  const snapshot = await new SessionIndex(() => dirname(dirname(path))).scan();
  expect(snapshot.changed.map((file) => file.id)).toContain(host.threadId);
  const started = barrier(),
    release = barrier();
  vi.mocked(host.pi.scanSessions).mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return snapshot as never;
  });
  const reconciliation = host.threads.reconcile();
  await started.promise;
  try {
    await host.threads.remove(host.threadId);
  } finally {
    release.resolve();
    await reconciliation;
  }
  expect(await host.rows.get(host.threadId)).toBeUndefined();
}, 20000);

it('still owns the published prefix if a retry with new turns fails before rename', async () => {
  const path = await failedFirstImport(host);
  const before = readFileSync(path, 'utf8');
  await host.run('one more');
  vi.spyOn(host.rows, 'changeEngine').mockResolvedValueOnce(false);
  await expect(host.threads.patch(host.threadId, { harness: piHarness })).rejects.toThrow(/thread changed/i);
  expect(readFileSync(path, 'utf8')).toBe(before);
  await host.threads.remove(host.threadId);
  expect(readdirSync(dirname(path)).filter((f) => f.endsWith('.jsonl'))).toEqual([]);
}, 20000);

it('leaves externally changed imports intact on both retry and deletion', async () => {
  const path = await failedFirstImport(host);
  const before = readFileSync(path, 'utf8');
  const changed = before + '\n';
  writeFileSync(path, changed);
  await expect(host.threads.patch(host.threadId, { harness: piHarness })).rejects.toThrow('edited');
  await expect(host.threads.remove(host.threadId)).rejects.toThrow('edited');
  expect(readFileSync(path, 'utf8')).toBe(changed);
  expect((await host.rows.get(host.threadId))?.harness.kind).toBe('acp');
  writeFileSync(path, before);
  await host.threads.patch(host.threadId, { harness: piHarness });
  expect(await host.rows.pendingImport(host.threadId)).toBeUndefined();
}, 20000);

it('keeps a pending import when its project folder is offline, even if the session root is readable', async () => {
  host.threadId = (await host.createAcp()).id;
  await host.run('check');
  vi.spyOn(host.rows, 'changeEngine').mockResolvedValueOnce(false);
  const change = () => host.threads.patch(host.threadId, { harness: piHarness });
  await expect(change()).rejects.toThrow(/thread changed/i);
  const pending = (await host.rows.pendingImport(host.threadId))!;
  const folder = dirname(pending.path);
  expect(readdirSync(folder)).toEqual([]);
  const detached = join(host.dir, 'detached');
  renameSync(folder, detached);
  await expect(change()).rejects.toThrow(/reconnect/i);
  await expect(host.threads.remove(host.threadId)).rejects.toThrow(/reconnect/i);
  expect(await host.rows.pendingImport(host.threadId)).toEqual(pending);
  renameSync(detached, folder);
  await expect(change()).resolves.toMatchObject({ harness: piHarness });
}, 20000);

it('deletes the verified first import left behind by a pre-journal build', async () => {
  const path = await failedFirstImport(host);
  await host.db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(host.threadId);
  await host.threads.remove(host.threadId);
  await host.threads.reconcile();
  expect(existsSync(path)).toBe(false);
  expect(await host.rows.get(host.threadId)).toBeUndefined();
}, 20000);

it('refuses to delete an unverified file at the pre-journal import path', async () => {
  const path = await failedFirstImport(host);
  await host.db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(host.threadId);
  const edited = readFileSync(path, 'utf8').replace('pi-kit.engine-import', 'unrelated-marker');
  writeFileSync(path, edited);
  await expect(host.threads.remove(host.threadId)).rejects.toThrow(/cannot be verified/i);
  expect(readFileSync(path, 'utf8')).toBe(edited);
  expect(await host.rows.get(host.threadId)).toBeDefined();
}, 20000);

it('keeps an edited session even if its old import marker and messages still match', async () => {
  const path = await failedFirstImport(host);
  await host.db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(host.threadId);
  const piModule = await loader.loadPi();
  piModule.SessionManager.open(path).appendSessionInfo('Edited from the command line');
  await expect(host.threads.remove(host.threadId)).rejects.toThrow(path);
  expect(readFileSync(path, 'utf8')).toContain('Edited from the command line');
  expect(await host.rows.get(host.threadId)).toBeDefined();
}, 20000);

it('deletes a verified older import even when the thread has a parked, unwritten draft', async () => {
  host.threadId = (await host.threads.create(host.cwd)).id;
  await host.threads.patch(host.threadId, { harness: { kind: 'acp', agentId: 'antigravity' } });
  const parked = (await host.rows.get(host.threadId))!.parkedSessionPath!;
  expect(existsSync(parked)).toBe(false);
  await host.run('check');
  const folder = dirname(parked);
  mkdirSync(folder, { recursive: true });
  const files = () => readdirSync(folder).filter((f) => f.endsWith('.jsonl'));
  await failImportCommit(host, () => files().length === 1);
  const path = join(folder, files()[0]);
  expect((await host.rows.pendingImport(host.threadId))?.path).toBe(path);
  await host.db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(host.threadId);
  await host.threads.remove(host.threadId);
  scanDisk(host, path);
  await host.threads.reconcile();
  expect(existsSync(path)).toBe(false);
  expect(await host.rows.get(host.threadId)).toBeUndefined();
}, 20000);

it.each([false, true])(
  'verifies a rediscovered pre-journal import before removal (edited = %s)',
  async (edited) => {
    const path = await failedFirstImport(host);
    await host.db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(host.threadId);
    const folder = dirname(path),
      detached = join(host.dir, 'detached');
    renameSync(folder, detached);
    await host.threads.remove(host.threadId);
    expect(await host.rows.get(host.threadId)).toBeUndefined();
    const proof = await host.rows.importProof(host.threadId, path);
    expect(proof).toBeDefined();
    expect(proof).not.toContain('check');
    expect(existsSync(folder)).toBe(false);
    renameSync(detached, folder);
    if (edited)
      (await loader.loadPi()).SessionManager.open(path).appendMessage({
        role: 'user',
        content: 'CLI edit',
        timestamp: Date.now(),
      });
    await host.threads.reconcile();
    await host.threads.reconcile();
    expect(await host.rows.importProof(host.threadId, path)).toBeUndefined();
    expect(existsSync(path)).toBe(edited);
    if (edited) expect(readFileSync(path, 'utf8')).toContain('CLI edit');
    else expect(await host.rows.get(host.threadId)).toBeUndefined();
  },
  20000,
);
