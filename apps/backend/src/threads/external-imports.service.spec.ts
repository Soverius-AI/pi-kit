import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../db/database.service';
import type { MetaRepository } from '../db/meta.repository';
import type { ThreadsRepository } from '../db/threads.repository';
import { ThreadsService } from './threads.service';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { ExternalImportsService } from './external-imports.service';
import * as external from './external-sessions';
import * as files from '../pi/session-files';
import { SessionIndex } from '../pi/session-index';
import { setupThreadStore } from './threads.testing';

vi.mock('../pi/load-pi', () => ({ loadPi: async () => await import('@earendil-works/pi-coding-agent') }));

let base: string;
let project: string;
let db: DatabaseService;
let rows: ThreadsRepository;
let meta: MetaRepository;
let service: ThreadsService;

describe('external imports', () => {
  const writeHistory = vi.fn();
  let snapshot: external.ExternalSnapshot;
  let imports: ExternalImportsService;

  beforeEach(async () => {
    ({ base, project, db, rows, meta } = await setupThreadStore());
    snapshot = {
      key: external.fingerprint('source'),
      source: 'claude-code',
      nativeId: 'original',
      title: 'Original chat',
      updatedAt: 1,
      fingerprint: external.fingerprint('first'),
      messages: [{ role: 'user', text: 'Original context', timestamp: 1 }],
    };
    vi.spyOn(external, 'discoverExternalSessions').mockImplementation(async () => ({
      sessions: [snapshot],
      unavailable: [],
      skipped: 0,
    }));
    let count = 0;
    writeHistory.mockReset().mockImplementation(async () => {
      const id = `copy-${++count}`;
      const path = join(base, `${id}.jsonl`);
      writeFileSync(path, JSON.stringify({ type: 'session', id }) + '\n');
      return { id, path, cwd: project };
    });
    service = new ThreadsService(
      rows,
      { lastRun: () => undefined } as never,
      meta,
      { importHistory: writeHistory, dispose: () => undefined, trashSession: () => 'trash' } as never,
      {
        stateOf: () => ({ activity: 'idle', lastRun: null }),
        gone: () => undefined,
        listChanged: () => undefined,
      } as never,
      { describe: () => undefined } as never,
      { headOf: async () => null } as never,
      { defaultCwd: project } as never,
      ThreadProtectionTesting.bypass(),
    );
    vi.spyOn(service, 'reconcile').mockResolvedValue();
    imports = new ExternalImportsService(service, meta, { importHistory: writeHistory } as never);
  });

  it('deduplicates simultaneous and repeated imports while leaving native pi parent paths empty', async () => {
    const request = { key: snapshot.key, fingerprint: snapshot.fingerprint };
    const [first, concurrent] = await Promise.all([
      imports.importSession(project, request),
      imports.importSession(project, request),
    ]);
    expect(concurrent.id).toBe(first.id);
    expect((await imports.importSession(project, request)).id).toBe(first.id);
    expect(writeHistory).toHaveBeenCalledTimes(1);
    expect((await rows.get(first.id))?.parentSessionPath).toBeNull();
    expect((await imports.discover(project)).sessions[0]).toMatchObject({
      status: 'imported',
      importedThreadId: first.id,
    });
  });

  it('creates another snapshot for changed history, and rejects a stale review without writing anything', async () => {
    const first = await imports.importSession(project, { key: snapshot.key, fingerprint: snapshot.fingerprint });
    const previous = snapshot.fingerprint;
    snapshot = {
      ...snapshot,
      fingerprint: external.fingerprint('second'),
      messages: [...snapshot.messages, { role: 'assistant', text: 'More source work', timestamp: 2 }],
    };
    expect((await imports.discover(project)).sessions[0].status).toBe('changed');
    await expect(
      imports.importSession(project, { key: snapshot.key, fingerprint: external.fingerprint('stale') }),
    ).rejects.toThrow('changed');
    expect(writeHistory).toHaveBeenCalledTimes(1);
    const second = await imports.importSession(project, { key: snapshot.key, fingerprint: snapshot.fingerprint });
    expect(second.id).not.toBe(first.id);
    expect(await rows.get(first.id)).toBeDefined();
    expect((await imports.importSession(project, { key: snapshot.key, fingerprint: previous })).id).toBe(first.id);
    expect(writeHistory).toHaveBeenCalledTimes(2);
  });

  it('offers a deleted copy as new and recreates it on request', async () => {
    const request = { key: snapshot.key, fingerprint: snapshot.fingerprint };
    const first = await imports.importSession(project, request);
    await rows.delete(first.id);
    expect((await imports.discover(project)).sessions[0].status).toBe('new');
    const original = snapshot;
    snapshot = { ...snapshot, fingerprint: external.fingerprint('continued') };
    expect((await imports.discover(project)).sessions[0].status).toBe('new');
    snapshot = original;
    expect((await imports.importSession(project, request)).id).not.toBe(first.id);
    expect(writeHistory).toHaveBeenCalledTimes(2);
  });

  it('forgets what a deleted thread imported and keeps the other copies', async () => {
    const first = await imports.importSession(project, { key: snapshot.key, fingerprint: snapshot.fingerprint });
    snapshot = {
      ...snapshot,
      fingerprint: external.fingerprint('second'),
      messages: [...snapshot.messages, { role: 'assistant', text: 'More source work', timestamp: 2 }],
    };
    const second = await imports.importSession(project, { key: snapshot.key, fingerprint: snapshot.fingerprint });
    const owners = async () =>
      Object.values((await meta.getSetting('imports')) as Record<string, Record<string, string>>).flatMap((versions) =>
        Object.values(versions),
      );
    expect(new Set(await owners())).toEqual(new Set([first.id, second.id]));
    await service.remove(first.id);
    expect(new Set(await owners())).toEqual(new Set([second.id]));
    await service.remove(second.id);
    expect(await meta.allSettings()).not.toHaveProperty('imports');
  });

  it('answers a Codex source that changed or cannot be read with a conflict', async () => {
    snapshot = { ...snapshot, source: 'codex', messages: [] };
    vi.spyOn(external, 'loadCodexSnapshot').mockRejectedValue(new Error('Codex session reader timed out.'));
    await expect(
      imports.importSession(project, { key: snapshot.key, fingerprint: snapshot.fingerprint }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(writeHistory).not.toHaveBeenCalled();
  });

  it('reuses identical normalized history after a metadata-only source change', async () => {
    const first = await imports.importSession(project, { key: snapshot.key, fingerprint: snapshot.fingerprint });
    snapshot = { ...snapshot, fingerprint: external.fingerprint('metadata-change') };
    const second = await imports.importSession(project, { key: snapshot.key, fingerprint: snapshot.fingerprint });
    expect(second.id).toBe(first.id);
    expect(writeHistory).toHaveBeenCalledTimes(1);
    expect((await imports.discover(project)).sessions[0].status).toBe('imported');
  });

  it('keeps external history out of the index on a failed claim and publishes one copy on retry', async () => {
    const index = new SessionIndex(() => join(base, 'pi'));
    const importHistory = async (
      cwd: string,
      title: string,
      messages: external.ImportedMessage[],
      origin: Record<string, unknown>,
      options: files.CopyOptions,
    ) =>
      await files.importHistory(cwd, title, messages, origin, { ...options, sessionDir: join(base, 'pi', 'project') });
    service = new ThreadsService(
      rows,
      {} as never,
      meta,
      {
        scanSessions: async () => await index.scan(),
        has: () => false,
        treeSource: async (_id: string, path: string) => await files.readSession(path),
        modelWindow: async () => undefined,
      } as never,
      { stateOf: () => ({ activity: 'idle', lastRun: null }), listChanged: vi.fn(), touchAll: vi.fn() } as never,
      { describe: () => undefined, sweep: async () => undefined } as never,
      {
        headOf: async () => {
          await service.reconcile();
          return null;
        },
        estimateBases: async () => undefined,
      } as never,
      { defaultCwd: project } as never,
      ThreadProtectionTesting.bypass(),
    );
    imports = new ExternalImportsService(service, meta, { importHistory } as never);
    const request = { key: snapshot.key, fingerprint: snapshot.fingerprint };
    await db.db.exec(
      "CREATE TEMP TRIGGER fail_external_claim BEFORE INSERT ON threads BEGIN SELECT RAISE(ABORT,'adoption failed'); END;",
    );
    await expect(imports.importSession(project, request)).rejects.toThrow('adoption failed');
    await db.db.exec('DROP TRIGGER fail_external_claim');
    await service.reconcile();
    expect(await rows.all()).toEqual([]);
    expect(await rows.pendingCopies()).toEqual([]);
    const imported = await imports.importSession(project, request);
    expect(await rows.all()).toHaveLength(1);
    expect(await rows.get(imported.id)).toMatchObject({
      title: 'Original chat',
      messageCount: 1,
      parentSessionPath: null,
      origin: 'app',
    });
    expect((await imports.importSession(project, request)).id).toBe(imported.id);
    expect((await imports.discover(project)).sessions[0].status).toBe('imported');
  });
});
