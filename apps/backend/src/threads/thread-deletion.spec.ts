import '../app/telemetry-off';
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { MetaRepository } from '../db/meta.repository';
import { readSession } from '../pi/session-files';
import { removalFiles } from './session-removal';
import * as loader from '../pi/load-pi';
import { acpHarness, type EngineHost, piHarness, setupEngineHost } from '../agui/testing/engine-host.testing';
import { provider, scriptedModel } from '../agui/testing/scripted-model.testing';
import { importedConversation, scanDisk } from './pi-import.testing';

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
});

it.each(['active', 'parked'])(
  'retains the %s Pi conversation when the session volume is offline',
  async (state) => {
    const path = await importedConversation(host);
    scanDisk(host, path);
    await host.threads.reconcile();
    if (state === 'parked') await host.threads.patch(host.threadId, { harness: acpHarness });
    const root = dirname(dirname(path)),
      detached = join(host.dir, 'detached');
    expect(root).toBe(join(host.dir, 'agent', 'sessions'));
    renameSync(root, detached);
    if (state === 'parked')
      await expect(host.threads.patch(host.threadId, { harness: piHarness })).rejects.toThrow(/reconnect/i);
    await expect(host.threads.remove(host.threadId)).rejects.toThrow(/reconnect/i);
    renameSync(detached, root);
    scanDisk(host, path);
    await host.threads.reconcile();
    expect(await host.rows.get(host.threadId)).toMatchObject({ origin: 'app' });
    expect((await host.rows.engineDisplay(host.threadId)).size).toBe(1);
    await host.threads.remove(host.threadId);
    expect(existsSync(path)).toBe(false);
    expect(await host.rows.get(host.threadId)).toBeUndefined();
  },
  20000,
);

it('allows deleting a Pi draft before the SDK has created its folder', async () => {
  await host.rows.insertDraft({ id: 'empty', cwd: host.cwd, sessionPath: join(host.dir, 'absent', 'empty.jsonl') });
  await host.threads.remove('empty');
  expect(await host.rows.get('empty')).toBeUndefined();
}, 20000);

it('retains the original row, pin and tool cards when a missing file returns while stopping children', async () => {
  const path = await importedConversation(host);
  scanDisk(host, path);
  await host.threads.reconcile();
  await host.rows.update(host.threadId, { pinned: true });
  const held = join(host.dir, 'held');
  renameSync(path, held);
  host.threads.onDeleting(async (id) => {
    if (id === host.threadId) renameSync(held, path);
  });
  await host.threads.reconcile();
  await host.threads.reconcile();
  expect(await host.rows.get(host.threadId)).toMatchObject({ origin: 'app', pinned: true });
  expect((await host.rows.engineDisplay(host.threadId)).size).toBe(1);
}, 20000);

it('recovers Freehand memory cleanup after interruption immediately after the parent commit', async () => {
  await scriptedModel(host.dir);
  host.threadId = (await host.createFreehand()).id;
  await host.run('check', provider);
  const original = host.rows.delete.bind(host.rows);
  vi.spyOn(host.rows, 'delete').mockImplementationOnce(async (id) => {
    await original(id);
    throw new Error('injected stop after commit');
  });
  await expect(host.threads.remove(host.threadId)).rejects.toThrow('injected stop after commit');
  expect(await host.rows.get(host.threadId)).toBeUndefined();
  expect(await host.rows.pendingCleanups()).toEqual([{ id: host.threadId, kind: 'freehand' }]);
  expect(host.freehandSessions()).toHaveLength(1);
  await expect(
    host.rows.insertDraft({ id: host.threadId, cwd: host.cwd, sessionPath: join(host.dir, 'new.jsonl') }),
  ).rejects.toThrow(/cleanup/i);
  await expect(host.log.beginRun(host.threadId, 'reuse')).rejects.toThrow(/delet|cleanup/i);
  await host.threads.onApplicationBootstrap();
  try {
    await host.threads.reconcile();
  } finally {
    host.threads.onModuleDestroy();
  }
  expect(host.freehandSessions()).toEqual([]);
  expect(await host.rows.pendingCleanups()).toEqual([]);
}, 20000);

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'retries Freehand cleanup after permissions are restored',
  async () => {
    await scriptedModel(host.dir);
    host.threadId = (await host.createFreehand()).id;
    await host.run('check', provider);
    const memory = join(host.dir, host.freehandSessions()[0]);
    const mode = statSync(memory).mode;
    chmodSync(memory, 0o500);
    try {
      await expect(host.threads.remove(host.threadId)).resolves.toBeUndefined();
      expect(await host.rows.get(host.threadId)).toBeUndefined();
      await expect(host.threads.prepareRun(host.threadId, host.cwd)).rejects.toThrow(/being deleted/i);
      await host.threads.reconcile();
      expect(await host.rows.pendingCleanups()).toEqual([{ id: host.threadId, kind: 'freehand' }]);
    } finally {
      chmodSync(memory, mode);
    }
    await host.threads.reconcile();
    expect(host.freehandSessions()).toEqual([]);
    expect(await host.rows.pendingCleanups()).toEqual([]);
  },
  20000,
);

it('retries the deletion claim when the session volume reconnects after startup', async () => {
  const path = await importedConversation(host);
  scanDisk(host, path);
  expect(
    await host.rows.beginDeletion((await host.rows.get(host.threadId))!, 'delete', removalFiles(host.threadId, [path])),
  ).toBe(true);
  const folder = dirname(path),
    detached = join(host.dir, 'detached');
  renameSync(folder, detached);
  await host.threads.onApplicationBootstrap();
  try {
    await host.threads.reconcile();
    expect((await host.rows.get(host.threadId))?.deleting).toBe('delete');
    renameSync(detached, folder);
    await host.threads.reconcile();
    await host.threads.reconcile();
    expect(await host.rows.get(host.threadId)).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    expect(await host.rows.pendingCleanups()).toEqual([]);
  } finally {
    host.threads.onModuleDestroy();
  }
}, 20000);

it.each(['append', 'replacement'] as const)(
  'preserves a %s made while a deletion was waiting for storage',
  async (edit) => {
    const path = await importedConversation(host);
    scanDisk(host, path);
    const row = (await host.rows.get(host.threadId))!;
    await host.rows.beginDeletion(row, 'delete', removalFiles(host.threadId, [path]));
    const folder = dirname(path),
      detached = join(host.dir, 'detached');
    renameSync(folder, detached);
    await host.threads.reconcile();
    expect((await host.rows.get(host.threadId))?.deleting).toBe('delete');
    renameSync(detached, folder);
    if (edit === 'replacement') {
      const other = await host.pi.forkSession(path, host.cwd);
      renameSync(other.path, path);
    }
    const cli = (await loader.loadPi()).SessionManager.open(path);
    cli.appendMessage({ role: 'user', content: 'More recent work', timestamp: Date.now() });
    const newer = readFileSync(path);
    const independent = await host.pi.forkSession(path, host.cwd);
    await host.threads.reconcile();
    await host.threads.reconcile();
    expect(readFileSync(path)).toEqual(newer);
    expect((await host.rows.get(host.threadId))?.deleting).toBeUndefined();
    expect(await host.rows.get(independent.id)).toMatchObject({ origin: 'cli' });
    if (edit === 'replacement') await expect(host.threads.remove(host.threadId)).rejects.toMatchObject({ status: 409 });
  },
  20000,
);

it('indexes a restored file once cleanup releases the ID, even if its mtime has not changed', async () => {
  const path = await importedConversation(host);
  const bytes = readFileSync(path);
  scanDisk(host, path);
  await host.threads.reconcile();
  let block = true;
  host.threads.onDeleted(async () => {
    if (block) throw new Error('injected delayed cleanup');
  });
  await host.threads.remove(host.threadId);
  expect(await host.rows.get(host.threadId)).toBeUndefined();
  await expect(host.run('stale')).rejects.toMatchObject({ status: 409 });
  await expect(host.threads.prepareRun(host.threadId, host.cwd)).rejects.toMatchObject({ status: 409 });
  const restored = join(dirname(path), 'restored.jsonl');
  writeFileSync(restored, bytes);
  await host.threads.reconcile();
  expect(await host.rows.get(host.threadId)).toBeUndefined();
  block = false;
  await host.threads.reconcile();
  expect(await host.rows.pendingCleanups()).toEqual([]);
  expect(await host.rows.get(host.threadId)).toMatchObject({ origin: 'cli', sessionPath: restored });
}, 20000);

it('keeps a clean Git worktree when removing the session is refused', async () => {
  const path = await importedConversation(host);
  const { execFileSync } = await import('node:child_process');
  const { WorktreeService } = await import('../worktree/worktree.service');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd: host.cwd, encoding: 'utf8' },
    );
  const isolated = join(host.dir, 'scratch');
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'Initial');
  git('worktree', 'add', '-b', 'testing', isolated);
  await host.rows.setWorktree(host.threadId, { path: isolated, branch: 'testing', projectCwd: host.cwd, base: 'main' });
  const worktrees = new WorktreeService(
    new MetaRepository(host.db),
    host.rows,
    host.pi as never,
    { kill: () => undefined } as never,
    { useWorktrees: () => undefined } as never,
    host.status,
    {} as never,
  );
  Object.assign(host.threads, { worktrees });
  const { utimesSync } = await import('node:fs');
  const { sessionMtime } = await import('./session-files');
  const old = new Date(Date.now() - 20000);
  utimesSync(path, old, old);
  const original = sessionMtime(path)!;
  const file = await readSession(path);
  const selected = file.entries.find((e) => e.type === 'message')!.id;
  expect(selected).not.toBe(file.leafId);
  await host.rows.setLeaf(host.threadId, selected, original);
  await host.rows.setLogMtime(host.threadId, original);
  const events = await host.log.read(host.threadId);
  const bytes = readFileSync(path);
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    chmodSync(dirname(path), 0o555);
    try {
      await expect(host.threads.remove(host.threadId, 'remove')).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      chmodSync(dirname(path), 0o755);
    }
  }
  expect(existsSync(isolated)).toBe(true);
  expect((await host.rows.get(host.threadId))?.worktreePath).toBe(isolated);
  const unlisten = host.threads.onDeleting(async () => {
    git('worktree', 'lock', isolated);
  });
  try {
    await expect(host.threads.remove(host.threadId, 'remove')).rejects.toThrow(/lock/i);
  } finally {
    unlisten();
    git('worktree', 'unlock', isolated);
  }
  expect(readFileSync(path)).toEqual(bytes);
  expect(sessionMtime(path)).toBe(original);
  expect((await host.threads.prepareRun(host.threadId, host.cwd)).leafId).toBe(selected);
  await host.replay();
  expect(await host.log.read(host.threadId)).toEqual(events);
  expect((await host.rows.get(host.threadId))?.deleting).toBeUndefined();
  await host.threads.remove(host.threadId, 'remove');
  expect(existsSync(isolated)).toBe(false);
  expect(existsSync(path)).toBe(false);
}, 20000);
