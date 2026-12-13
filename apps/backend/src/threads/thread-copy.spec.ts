import '../app/telemetry-off';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { sessionProof } from '../pi/session-identity';
import * as loader from '../pi/load-pi';
import { acpHarness, type EngineHost, messages, setupEngineHost } from '../agui/testing/engine-host.testing';
import { importedConversation, scanDisk } from './pi-import.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../agui/testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
});

it.each(['fork', 'clone'] as const)(
  'keeps imported tool cards after %s and deletion of the original',
  async (method) => {
    scanDisk(host, await importedConversation(host));
    const old = host.threadId;
    const child = await host.threads[method](old);
    host.threadId = child.id;
    await host.threads.remove(old);
    const tools = messages(await host.replay()).filter(
      (m) => m.role === 'tool' && JSON.stringify(m).includes('test-ok'),
    );
    expect(tools).toHaveLength(1);
    expect(await host.turnTexts()).toEqual(['check']);
    expect(readFileSync(child.sessionPath!, 'utf8')).not.toContain('test-ok');
  },
  20000,
);

it('preserves unrelated edits at a fork destination when saving the cards fails', async () => {
  const path = await importedConversation(host);
  scanDisk(host, path);
  const old = host.threadId;
  const make = host.pi.forkSession;
  let dest = '',
    staged = '';
  vi.spyOn(host.pi, 'forkSession').mockImplementationOnce(async (...args) => {
    const fork = await make(...args);
    staged = fork.staged!;
    dest = fork.path;
    expect(existsSync(staged)).toBe(true);
    expect(existsSync(dest)).toBe(false);
    await host.threads.reconcile();
    expect(await host.rows.get(fork.id)).toBeUndefined();
    await expect(host.threads.remove(old)).rejects.toThrow(/copied/);
    await expect(host.threads.patch(old, { harness: acpHarness })).rejects.toThrow(/cannot change/);
    writeFileSync(dest, 'An independent user edit');
    return fork;
  });
  await host.db.db.exec(
    "CREATE TEMP TRIGGER fail_copy BEFORE INSERT ON thread_engine_display BEGIN SELECT RAISE(ABORT, 'card failure'); END;",
  );
  await expect(host.threads.fork(old)).rejects.toThrow('card failure');
  await host.db.db.exec('DROP TRIGGER fail_copy');
  expect(existsSync(staged)).toBe(false);
  expect(readFileSync(dest, 'utf8')).toBe('An independent user edit');
  const retry = await host.threads.fork(old);
  expect((await host.rows.engineDisplay(retry.id)).size).toBe(1);
  expect((await host.rows.engineDisplay(old)).size).toBe(1);
}, 20000);

it('publishes a pending copy with its cards on restart and blocks early runs', async () => {
  const path = await importedConversation(host);
  scanDisk(host, path);
  const copy = await host.pi.forkSession(path, host.cwd, { stage: true });
  await host.rows.claimCopy(
    {
      id: copy.id,
      sessionPath: copy.path,
      cwd: host.cwd,
      staged: copy.staged,
      proof: sessionProof(copy.staged!, copy.id),
    },
    await host.rows.engineDisplay(host.threadId),
  );
  await expect(host.threads.prepareRun(copy.id, host.cwd)).rejects.toMatchObject({ status: 409 });
  await expect(host.log.beginRun(copy.id, 'pending')).rejects.toMatchObject({
    status: 409,
    message: 'This copy is still being published.',
  });
  await expect(host.threads.remove(copy.id)).rejects.toMatchObject({ status: 409 });
  await host.threads.onApplicationBootstrap();
  try {
    await host.threads.reconcile();
    await host.threads.reconcile();
  } finally {
    host.threads.onModuleDestroy();
  }
  expect((await host.rows.engineDisplay(copy.id)).size).toBe(1);
  expect((await host.rows.get(copy.id))?.origin).toBe('app');
  expect(existsSync(copy.path)).toBe(true);
  expect(existsSync(copy.staged!)).toBe(false);
  expect(await host.rows.pendingCopies()).toEqual([]);
}, 20000);

it.each(['append', 'replacement'] as const)(
  'checks a published copy after a restart with a CLI %s',
  async (edit) => {
    const path = await importedConversation(host);
    scanDisk(host, path);
    const copy = await host.pi.forkSession(path, host.cwd, { stage: true });
    const proof = sessionProof(copy.staged!, copy.id);
    await host.rows.claimCopy(
      { id: copy.id, sessionPath: copy.path, cwd: host.cwd, staged: copy.staged, proof },
      await host.rows.engineDisplay(host.threadId),
    );
    renameSync(copy.staged!, copy.path);
    if (edit === 'replacement') {
      const other = await host.pi.forkSession(path, host.cwd);
      renameSync(other.path, copy.path);
    }
    (await loader.loadPi()).SessionManager.open(copy.path).appendMessage({
      role: 'user',
      content: 'CLI input',
      timestamp: Date.now(),
    });
    await host.threads.reconcile();
    if (edit === 'replacement') {
      await expect(host.threads.remove(copy.id)).rejects.toMatchObject({ status: 409 });
      expect(await host.rows.pendingCopies()).toHaveLength(1);
    } else {
      expect(await host.rows.pendingCopies()).toHaveLength(0);
      expect((await host.threads.open(copy.id)).id).toBe(copy.id);
    }
    expect(readFileSync(copy.path, 'utf8')).toContain('CLI input');
  },
  20000,
);

it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
  'allows opening and running a published fork while staging cleanup waits',
  async () => {
    const path = await importedConversation(host);
    scanDisk(host, path);
    const copy = await host.pi.forkSession(path, host.cwd, { stage: true });
    const stage = dirname(copy.staged!);
    chmodSync(stage, 0o555);
    try {
      const adopted = await host.threads.adopt(copy);
      await host.threads.reconcile();
      expect((await host.threads.open(adopted.id)).id).toBe(copy.id);
      expect((await host.threads.prepareRun(copy.id, host.cwd)).sessionPath).toBe(copy.path);
      expect(await host.rows.pendingCopies()).toMatchObject([{ id: copy.id, path: null }]);
      await host.threads.remove(copy.id);
      expect(existsSync(copy.path)).toBe(false);
    } finally {
      chmodSync(stage, 0o755);
    }
    await host.threads.reconcile();
    expect(await host.rows.pendingCopies()).toHaveLength(0);
    expect(existsSync(copy.staged!)).toBe(false);
  },
  20000,
);

it('discards an unpublished fork after cleanup becomes possible, without touching an independent file', async () => {
  const path = await importedConversation(host);
  scanDisk(host, path);
  const copy = await host.pi.forkSession(path, host.cwd, { stage: true });
  await host.rows.deferCopyDiscard(copy.id, copy.staged!);
  writeFileSync(copy.path, 'user edit');
  await host.threads.retryCopies();
  expect(readFileSync(copy.path, 'utf8')).toBe('user edit');
  expect(existsSync(copy.staged!)).toBe(false);
  expect(await host.rows.pendingCopies()).toEqual([]);
}, 20000);

it('blocks leaving Pi with an offline fork before the first replay, then hands off its complete history', async () => {
  const path = await importedConversation(host);
  scanDisk(host, path);
  const fork = await host.threads.fork(host.threadId);
  host.threadId = fork.id;
  const before = (await host.rows.get(host.threadId))!;
  const folder = dirname(before.sessionPath!),
    detached = join(host.dir, 'detached');
  expect(before.messageCount).toBeGreaterThan(0);
  expect(await host.log.count(host.threadId)).toBe(0);
  renameSync(folder, detached);
  await expect(host.threads.openSession(host.threadId)).rejects.toThrow(/reconnect/i);
  await expect(host.threads.prepareRun(host.threadId, host.cwd)).rejects.toThrow(/reconnect/i);
  expect((await host.rows.get(host.threadId))?.sessionPath).toBe(before.sessionPath);
  await expect(host.threads.patch(host.threadId, { harness: acpHarness })).rejects.toThrow(/reconnect/i);
  await expect(host.threads.remove(host.threadId)).rejects.toThrow(/reconnect/i);
  renameSync(detached, folder);
  await host.threads.patch(host.threadId, { harness: acpHarness });
  expect((await host.threads.engineHistory(host.threadId)).map((t) => t.text)).toContain('check');
  expect((await host.rows.get(host.threadId))?.piFileWritten).toBe(true);
  renameSync(folder, detached);
  await expect(host.threads.remove(host.threadId)).rejects.toThrow(/reconnect/i);
  renameSync(detached, folder);
  await host.threads.remove(host.threadId);
  expect(existsSync(before.sessionPath!)).toBe(false);
}, 20000);
