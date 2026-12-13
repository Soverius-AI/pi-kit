import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Message } from '@ag-ui/core';
import { ConflictException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../db/database.service';
import { MetaRepository } from '../db/meta.repository';
import { type ThreadRow, ThreadsRepository } from '../db/threads.repository';
import { ThreadsService } from './threads.service';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { ExternalImportsService } from './external-imports.service';
import * as external from './external-sessions';
import * as files from '../pi/session-files';
import { SessionIndex } from '../pi/session-index';

vi.mock('../pi/load-pi', () => ({ loadPi: async () => await import('@earendil-works/pi-coding-agent') }));

let base: string;
let project: string;
let scratch: string;
let db: DatabaseService;
let rows: ThreadsRepository;
let meta: MetaRepository;
let service: ThreadsService;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'pk-threads-')));
  project = join(base, 'project');
  scratch = join(base, 'scratch');
  mkdirSync(project);
  mkdirSync(scratch);
  db = await DatabaseService.create({ dataDir: join(base, 'data') });
  rows = new ThreadsRepository(db);
  meta = new MetaRepository(db);
  const sessionPath = (name: string): string => {
    const path = join(base, `${name}.jsonl`);
    writeFileSync(path, JSON.stringify({ type: 'session', id: name }) + '\n');
    return path;
  };
  await rows.insertDraft({ id: 'plain', sessionPath: sessionPath('plain'), cwd: project, baseCommit: null });
  await rows.insertDraft({
    id: 'replay',
    sessionPath: sessionPath('replay'),
    cwd: scratch,
    baseCommit: null,
    worktree: { path: scratch, branch: 'pi-kit/verify-x', projectCwd: project, base: 'a'.repeat(40) },
  });
  const outcomes = {
    refreshBase: vi.fn(async () => undefined),
    track: vi.fn(async () => undefined),
    headOf: vi.fn(async () => null),
  };
  service = new ThreadsService(
    rows,
    {} as never,
    meta,
    {} as never,
    {} as never,
    {} as never,
    outcomes as never,
    { defaultCwd: project } as never,
    ThreadProtectionTesting.bypass(),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.onApplicationShutdown();
  rmSync(base, { recursive: true, force: true });
});

describe('internal room thread workspace registration', () => {
  beforeEach(() => {
    service = new ThreadsService(
      rows,
      {} as never,
      meta,
      {
        createSession: async (cwd: string, id: string) => ({ id, cwd, path: join(base, `${id}.jsonl`) }),
      } as never,
      { listChanged: vi.fn() } as never,
      {} as never,
      { headOf: async () => null, track: async () => undefined } as never,
      { dataDir: join(base, 'data'), defaultCwd: project } as never,
      ThreadProtectionTesting.bypass(),
    );
    vi.spyOn(service as unknown as { detail(row: unknown): Promise<unknown> }, 'detail').mockResolvedValue({});
  });
  it('retains a real project and its saved settings when creating a consultant there', async () => {
    await meta.touchWorkspace(project);
    await db.db.prepare('UPDATE workspaces SET collapsed = 1, agents_off = 1 WHERE cwd = ?').run(project);
    await service.create(project, 'Room research', undefined, undefined, { internal: true });
    expect(await meta.listWorkspaces()).toEqual([
      expect.objectContaining({ cwd: project, collapsed: true, agentsOff: true }),
    ]);
    await meta.forgetWorkspace(project);
    await service.create(project, 'Another internal chat', undefined, undefined, { internal: true });
    expect(await meta.listWorkspaces()).toEqual([]);
  });
  it('keeps a generated room workspace hidden after passive session reconciliation without hiding an existing owner registration', async () => {
    const cwd = join(base, 'data', 'rooms', 'personal', 'workspace');
    mkdirSync(cwd, { recursive: true });
    await service.create(cwd, 'Room lead', undefined, undefined, { internal: true });
    await meta.touchWorkspace(cwd, Date.now(), { passive: true });
    expect(await meta.listWorkspaces()).toEqual([]);
    await meta.touchWorkspace(cwd);
    await service.create(cwd, 'Room consultant', undefined, undefined, { internal: true });
    expect(await meta.listWorkspaces()).toEqual([expect.objectContaining({ cwd })]);
  });
});

describe('external imports', () => {
  const writeHistory = vi.fn();
  let snapshot: external.ExternalSnapshot;
  let imports: ExternalImportsService;

  beforeEach(async () => {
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
    await rows.delete('plain');
    await rows.delete('replay');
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

it('admits no run while or after a thread is deleted, and keeps it Sandboxed and runnable when its worktree cannot be removed', async () => {
  const protection = new ThreadProtectionTesting();
  protection.bindings.set('replay', {
    version: 1,
    mode: 'sandboxed',
    generation: 1,
    experimentalWindowsAccepted: false,
  });
  let refuse!: (error: Error) => void;
  const refreshBase = vi.fn(async () => undefined);
  const refused = new ThreadsService(
    rows,
    { lastRun: () => undefined } as never,
    meta,
    { dispose: vi.fn(), trashSession: vi.fn(() => 'trashed') } as never,
    { listChanged: vi.fn(), gone: vi.fn() } as never,
    { remove: vi.fn(() => new Promise((_, reject) => (refuse = reject))) } as never,
    { refreshBase, track: vi.fn(async () => undefined) } as never,
    { defaultCwd: project } as never,
    protection.service(),
  );
  const removing = refused.remove('replay', 'remove');
  await vi.waitFor(() => expect(refuse).toBeDefined());
  await expect(refused.prepareRun('replay', project, { open: true })).rejects.toThrow('being deleted');
  refuse(new Error('The worktree has uncommitted changes.'));
  await expect(removing).rejects.toThrow('uncommitted changes');
  expect(protection.bindings.get('replay')?.mode).toBe('sandboxed');
  await expect(refused.prepareRun('replay', project, { open: true })).resolves.toBeDefined();

  let based!: () => void;
  refreshBase.mockImplementationOnce(() => new Promise<undefined>((done) => (based = () => done(undefined))));
  const waiting = refused.prepareRun('replay', project, { open: true });
  await vi.waitFor(() => expect(based).toBeDefined());
  await refused.remove('replay', 'keep');
  based();
  await expect(waiting).rejects.toThrow('being deleted');
});

describe('prepareRun and a verification thread', () => {
  it('lets a verification thread run while its scratch worktree is there, in the worktree', async () => {
    await meta.markVerificationThread('replay', 'draft-1');
    const target = await service.prepareRun('replay', project);
    expect(target.cwd).toBe(scratch);
    expect(target.forceCwd).toBe(false);
  });

  it('refuses to run a verification thread whose worktree is gone: it would fall back to the project’s folder', async () => {
    await meta.markVerificationThread('replay', 'draft-1');
    await rows.clearWorktree('replay');
    await expect(service.prepareRun('replay', project)).rejects.toThrow(/cannot run again/);
    rmSync(scratch, { recursive: true, force: true });
    await expect(service.prepareRun('replay', project)).rejects.toThrow(/cannot run again/);
  });

  it('still opens it to read: the record can be looked at', async () => {
    await meta.markVerificationThread('replay', 'draft-1');
    await rows.clearWorktree('replay');
    await expect(service.prepareRun('replay', project, { open: true })).resolves.toMatchObject({
      sessionPath: expect.any(String),
    });
  });

  it('does not touch any other thread: a worktree thread whose worktree was deleted carries on in the project, as says', async () => {
    await rows.clearWorktree('replay');
    await expect(service.prepareRun('replay', project)).resolves.toMatchObject({ cwd: project });
    await expect(service.prepareRun('plain', project)).resolves.toMatchObject({ cwd: project });
  });
});

describe('session opening', () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
  };
  let protection: ReturnType<ThreadProtectionTesting['service']>;
  let refreshBase: ReturnType<typeof vi.fn>;
  let open: ReturnType<typeof vi.fn>;
  let release: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    protection = ThreadProtectionTesting.bypass();
    refreshBase = vi.fn(async () => undefined);
    open = vi.fn(async () => ({ threadId: 'plain' }));
    release = vi.spyOn(protection, 'release').mockResolvedValue();
    service = new ThreadsService(
      rows,
      { lastRun: () => undefined } as never,
      meta,
      { open, dispose: vi.fn(), trashSession: () => 'trash', isBusy: () => false } as never,
      { gone: vi.fn(), listChanged: vi.fn() } as never,
      {} as never,
      { refreshBase, track: async () => undefined } as never,
      { defaultCwd: project } as never,
      protection,
    );
  });

  it('shares preparation and session creation for concurrent cold opens, but caches no settled info', async () => {
    const preparation = deferred();
    const opening = deferred();
    refreshBase.mockImplementation(() => preparation.promise);
    open.mockImplementation(async () => {
      await opening.promise;
      return { threadId: 'plain' };
    });
    const lookups = vi.spyOn((service as unknown as { openingSessions: Map<string, unknown> }).openingSessions, 'get');
    const first = service.openSession('plain');
    const second = service.openSession('plain');
    await vi.waitFor(() => expect(refreshBase).toHaveBeenCalledTimes(1));
    expect(open).not.toHaveBeenCalled();
    preparation.resolve();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const third = service.openSession('plain');
    await vi.waitFor(() => expect(lookups).toHaveBeenCalledTimes(3));
    expect(refreshBase).toHaveBeenCalledTimes(1);
    opening.resolve();
    const infos = await Promise.all([first, second, third]);
    expect(infos[0]).toBe(infos[1]);
    expect(infos[0]).toBe(infos[2]);
    await service.openSession('plain');
    expect(refreshBase).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it.each(['preparation', 'opening'])('clears a failed %s so another request can retry', async (phase) => {
    const failure = deferred();
    const mock = phase === 'preparation' ? refreshBase : open;
    mock.mockImplementationOnce(async () => {
      await failure.promise;
      throw new Error('open failed');
    });
    const attempts = Promise.allSettled([service.openSession('plain'), service.openSession('plain')]);
    failure.resolve();
    expect(await attempts).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ message: 'open failed' }) },
      { status: 'rejected', reason: expect.objectContaining({ message: 'open failed' }) },
    ]);
    await expect(service.openSession('plain')).resolves.toMatchObject({ threadId: 'plain' });
    expect(refreshBase).toHaveBeenCalledTimes(2);
  });

  it('rejects joiners during deletion and prevents a prepared open from resurrecting a deleted draft', async () => {
    const preparation = deferred();
    const deleting = deferred();
    refreshBase.mockImplementation(() => preparation.promise);
    release.mockImplementation(() => deleting.promise);
    const attempts = Promise.allSettled([service.openSession('plain'), service.openSession('plain')]);
    const removal = service.remove('plain');
    await expect(service.openSession('plain')).rejects.toThrow('being deleted');
    deleting.resolve();
    await removal;
    preparation.resolve();
    expect((await attempts).every((result) => result.status === 'rejected')).toBe(true);
    expect(open).not.toHaveBeenCalled();
    await expect(service.openSession('plain')).rejects.toThrow('plain');
  });

  it('does not return shared info if deletion completes while session creation waits', async () => {
    const opening = deferred();
    open.mockImplementation(async () => {
      await opening.promise;
      return { threadId: 'plain' };
    });
    const attempt = service.openSession('plain');
    const result = Promise.allSettled([attempt]);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    await service.remove('plain');
    opening.resolve();
    expect((await result)[0]).toMatchObject({ status: 'rejected' });
    expect(await rows.get('plain')).toBeUndefined();
  });

  it('admits every joiner and rejects a protection generation change during preparation', async () => {
    const preparation = deferred();
    refreshBase.mockImplementation(() => preparation.promise);
    const attempts = Promise.allSettled([service.openSession('plain'), service.openSession('plain')]);
    await vi.waitFor(() => expect(refreshBase).toHaveBeenCalledTimes(1));
    const admission = vi.spyOn(protection, 'assertAdmitted').mockImplementation(() => {
      throw new ConflictException('changing protection');
    });
    await expect(service.openSession('plain')).rejects.toThrow('changing protection');
    admission.mockRestore();
    vi.spyOn(protection, 'binding').mockResolvedValue({
      version: 1,
      mode: 'bypass',
      generation: 1,
      experimentalWindowsAccepted: false,
    });
    preparation.resolve();
    expect((await attempts).every((result) => result.status === 'rejected')).toBe(true);
    await expect(service.openSession('plain')).resolves.toMatchObject({ threadId: 'plain' });
    // Even an already-open thread must still pass admission.
    vi.spyOn(protection, 'assertAdmitted').mockImplementation(() => {
      throw new ConflictException('changing protection');
    });
    await expect(service.openSession('plain')).rejects.toThrow('changing protection');
    expect(open).toHaveBeenCalledTimes(2);
  });
});

describe('reconcile timing diagnostics', () => {
  it.each([
    [50, false],
    [1500, true],
  ] as const)('keeps an unchanged %i ms pass quiet unless slow', async (elapsed, shouldLog) => {
    const { Logger } = await import('@nestjs/common');
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const timed = new ThreadsService(
      { all: () => [], pendingCleanups: async () => [], pendingCopies: async () => [] } as never,
      {} as never,
      {} as never,
      { scanSessions: async () => ({ all: [], changed: [], read: 0 }) } as never,
      {
        touchAll: () => {
          now = elapsed;
        },
      } as never,
      { sweep: async () => undefined } as never,
      { estimateBases: async () => undefined } as never,
      { defaultCwd: project } as never,
      ThreadProtectionTesting.bypass(),
    );
    try {
      await timed.reconcile();
      expect(log).toHaveBeenCalledTimes(shouldLog ? 1 : 0);
      if (shouldLog) expect(log).toHaveBeenCalledWith(expect.stringContaining('status 1500 ms; read 0'));
    } finally {
      clock.mockRestore();
      debug.mockRestore();
      log.mockRestore();
    }
  });

  it('logs completion only after measuring and status push, with all phase durations', async () => {
    const { Logger } = await import('@nestjs/common');
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    let finishMeasure!: () => void;
    const status = {
      listChanged: vi.fn(),
      touchAll: vi.fn(() => {
        now = 75;
        expect(log).not.toHaveBeenCalled();
      }),
    };
    const timed = new ThreadsService(
      {
        pendingCleanups: async () => [],
        pendingCopies: async () => [],
        all: () => {
          now = 30;
          return [];
        },
      } as never,
      {} as never,
      {} as never,
      {
        scanSessions: async () => {
          now = 10;
          return { all: [], changed: [], read: 1 };
        },
      } as never,
      status as never,
      { sweep: async () => undefined } as never,
      { estimateBases: async () => undefined } as never,
      { defaultCwd: project } as never,
      ThreadProtectionTesting.bypass(),
    );
    const measure = vi
      .spyOn(timed as unknown as { refreshForkCountsAndContexts(): Promise<void> }, 'refreshForkCountsAndContexts')
      .mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishMeasure = resolve;
          }),
      );
    try {
      const pending = timed.reconcile();
      await vi.waitFor(() => expect(measure).toHaveBeenCalledOnce());
      expect(log).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith('Reconcile upsert end (20 ms); measure begin');
      now = 70;
      finishMeasure();
      await pending;
      expect(status.touchAll).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith(
        'Reconciled 0 sessions in 75 ms (scan 10, upsert 20, measure 40, status 5 ms; read 1, +0, -0)',
      );
      expect(debug).toHaveBeenCalledWith('Reconcile status end (5 ms); complete (75 ms)');
    } finally {
      finishMeasure?.();
      measure.mockRestore();
      clock.mockRestore();
      debug.mockRestore();
      log.mockRestore();
    }
  });
});

describe('threads over real session files', () => {
  let index: SessionIndex;
  let disk: ThreadsService;
  const sessions = () => join(base, 'pi');
  const folder = () => join(base, 'pi', 'project');
  const card = (id: string, output: string): Message[] => [
    {
      id: `${id}-call`,
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: `${id}-tc`, type: 'function', function: { name: 'bash', arguments: '{"command":"npm test"}' } },
      ],
    },
    { id: `${id}-result`, role: 'tool', toolCallId: `${id}-tc`, content: output },
  ];

  beforeEach(async () => {
    await rows.delete('plain');
    await rows.delete('replay');
    index = new SessionIndex(sessions);
    disk = new ThreadsService(
      rows,
      { lastRun: () => undefined } as never,
      meta,
      {
        dispose: vi.fn(),
        scanSessions: async () => await index.scan(),
        has: () => false,
        treeSource: async (_id: string, path: string) => await files.readSession(path),
        modelWindow: async () => undefined,
        // pi's `forkFrom` through `files.forkSession`, but into the test's folder rather than the user's agent folder.
        forkSession: async (path: string, cwd: string, options?: files.CopyOptions) =>
          await files.forkSession(path, cwd, { ...options, sessionDir: join(base, 'pi', 'forks') }),
        cloneSession: files.cloneSession,
      } as never,
      {
        stateOf: () => ({ activity: 'idle', lastRun: null }),
        listChanged: vi.fn(),
        touchAll: vi.fn(),
        gone: vi.fn(),
      } as never,
      { describe: () => undefined, sweep: async () => undefined } as never,
      { headOf: async () => null, estimateBases: async () => undefined } as never,
      { defaultCwd: project } as never,
      ThreadProtectionTesting.bypass(),
    );
    vi.spyOn(disk as unknown as { detail(row: ThreadRow): Promise<unknown> }, 'detail').mockImplementation(
      async (row) => row,
    );
  });

  describe('reconcile', () => {
    /** An app thread with a pi file of two messages and a display row, as a reconcile pass leaves it. */
    const appThread = async () => {
      const made = await files.importHistory(
        project,
        'Kept',
        [
          { role: 'user', text: 'Run the tests', timestamp: 1 },
          { role: 'assistant', text: 'All tests pass.', timestamp: 2 },
        ],
        {},
        folder(),
      );
      await rows.insertDraft({ id: made.id, sessionPath: made.path, cwd: project, baseCommit: null });
      await rows.addEngineDisplay(made.id, new Map([['entry', card('a', 'ok')]]));
      await disk.reconcile();
      expect(await rows.get(made.id)).toMatchObject({ origin: 'app', messageCount: 2 });
      return made;
    };
    const intact = async (id: string) => {
      expect(await rows.get(id)).toMatchObject({ origin: 'app', messageCount: 2 });
      expect((await rows.engineDisplay(id)).size).toBe(1);
    };

    it('keeps a thread and its rows while the sessions volume is missing, also after a restart, and removes them once a readable folder lacks the file', async () => {
      const made = await appThread();
      renameSync(sessions(), join(base, 'unmounted'));
      await disk.reconcile();
      await intact(made.id);
      // A restart: a fresh index knows nothing, and the folder still cannot be listed.
      index = new SessionIndex(sessions);
      await disk.reconcile();
      await intact(made.id);

      renameSync(join(base, 'unmounted'), sessions());
      await disk.reconcile();
      await intact(made.id);

      rmSync(made.path);
      await disk.reconcile();
      expect(await rows.get(made.id)).toBeUndefined();
      expect((await rows.engineDisplay(made.id)).size).toBe(0);
    });

    it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
      'keeps a thread whose session folder loses access (EACCES), and does not reindex it as a CLI session when access returns',
      async () => {
        const made = await appThread();
        try {
          chmodSync(dirname(made.path), 0o000);
          await disk.reconcile();
          await intact(made.id);
          index = new SessionIndex(sessions);
          await disk.reconcile();
          await intact(made.id);
        } finally {
          chmodSync(dirname(made.path), 0o755);
        }
        await disk.reconcile();
        await intact(made.id);
      },
    );
  });

  describe('fork and clone of a thread with imported tool cards', () => {
    /** A pi file an engine switch wrote (the import marker, then text only), with a second branch from the question. */
    const engineSession = async () => {
      const pi = await import('@earendil-works/pi-coding-agent');
      const manager = pi.SessionManager.create(project, folder());
      manager.appendCustomEntry('pi-kit.engine-import', { threadId: manager.getSessionId(), revision: 0 });
      const question = manager.appendMessage(
        files.importedMessage({ role: 'user', text: 'Run the tests', timestamp: 1 }),
      );
      const answer = manager.appendMessage(
        files.importedMessage({ role: 'assistant', text: 'All tests pass.', timestamp: 2 }),
      );
      manager.branch(question);
      const other = manager.appendMessage(
        files.importedMessage({ role: 'assistant', text: 'Trying another way.', timestamp: 3 }),
      );
      const source = { id: manager.getSessionId(), path: manager.getSessionFile() as string, answer, other };
      await rows.insertDraft({ id: source.id, sessionPath: source.path, cwd: project, baseCommit: null });
      await rows.addEngineDisplay(
        source.id,
        new Map([
          [answer, card('a', 'TOOL-OUTPUT-ANSWER')],
          [other, card('o', 'TOOL-OUTPUT-OTHER')],
        ]),
      );
      return source;
    };
    /** What the model reads of a copy: pi's file, which must hold neither a tool result nor its output. */
    const modelSees = async (path: string) => {
      const text = readFileSync(path, 'utf8');
      expect(text).not.toContain('TOOL-OUTPUT');
      const session = await files.readSession(path);
      const roles = session.entries.map((e) => (e['message'] as { role?: string } | undefined)?.role);
      expect(roles).toContain('assistant');
      expect(roles).not.toContain('toolResult');
    };

    it('a fork takes the cards of every entry it copied, and keeps them when the source is deleted', async () => {
      const source = await engineSession();
      const fork = (await disk.fork(source.id)) as unknown as ThreadRow;
      expect(fork.id).not.toBe(source.id);
      const copied = await rows.engineDisplay(fork.id);
      expect([...copied.keys()].sort()).toEqual([source.answer, source.other].sort());
      expect(copied.get(source.answer)).toEqual(card('a', 'TOOL-OUTPUT-ANSWER'));
      await modelSees(fork.sessionPath as string);

      await rows.delete(source.id);
      rmSync(source.path);
      await disk.reconcile();
      expect(await rows.get(fork.id)).toBeDefined();
      expect([...(await rows.engineDisplay(fork.id)).keys()].sort()).toEqual([source.answer, source.other].sort());
    });

    it('a clone of one branch takes only that branch’s cards', async () => {
      const source = await engineSession();
      const clone = (await disk.fork(source.id, { entryId: source.answer })) as unknown as ThreadRow;
      const copied = await rows.engineDisplay(clone.id);
      expect([...copied.keys()]).toEqual([source.answer]);
      expect(copied.get(source.answer)).toEqual(card('a', 'TOOL-OUTPUT-ANSWER'));
      await modelSees(clone.sessionPath as string);
      // Staged beside the source and published there, with the source as its parent.
      expect(dirname(clone.sessionPath as string)).toBe(folder());
      expect(await files.readSession(clone.sessionPath as string)).toMatchObject({
        id: clone.id,
        parentSessionPath: source.path,
      });
      expect(readdirSync(join(folder(), files.STAGING_DIR))).toEqual([]);
      // The source keeps its own rows.
      expect((await rows.engineDisplay(source.id)).size).toBe(2);
    });

    describe('a copy before it is published', () => {
      type Copy = { id: string; path: string; cwd: string; staged: string };
      let pi: {
        forkSession(path: string, cwd: string, options?: files.CopyOptions): Promise<Copy>;
        trashSession(path: string): string;
      };
      const forks = () => join(base, 'pi', 'forks');
      const posix = process.platform !== 'win32' && process.getuid?.() !== 0;
      beforeEach(() => {
        pi = (disk as unknown as { sessions: typeof pi }).sessions;
        // The real one moves files to the user's Trash.
        pi.trashSession = vi.fn((path: string) => {
          rmSync(path, { force: true });
          return 'unlink';
        });
      });
      /** Runs `during` once, after pi has written the staged copy and before the app adopts it. */
      const whileCopying = (during: (copy: Copy) => Promise<void>) => {
        const fork = pi.forkSession.bind(pi);
        pi.forkSession = async (path, cwd, options) => {
          pi.forkSession = fork;
          const copy = await fork(path, cwd, options);
          await during(copy);
          return copy;
        };
      };
      const cards = async (id: string) => [...(await rows.engineDisplay(id)).keys()].sort();
      const failCards = () =>
        db.db.exec(
          "CREATE TEMP TRIGGER fail_copy BEFORE INSERT ON thread_engine_display BEGIN SELECT RAISE(ABORT, 'Simulated SQLite IO error'); END;",
        );

      it('stages the copy where no scan lists it, then publishes it where pi would have written it, with its cards', async () => {
        const source = await engineSession();
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          expect(dirname(made.staged)).toBe(join(forks(), files.STAGING_DIR));
          expect(existsSync(made.path)).toBe(false);
          await disk.reconcile();
          expect(await rows.get(made.id)).toBeUndefined();
        });
        const fork = (await disk.fork(source.id)) as unknown as ThreadRow;
        expect(fork).toMatchObject({ id: copy.id, sessionPath: copy.path });
        expect(dirname(copy.path)).toBe(forks());
        expect(existsSync(copy.staged)).toBe(false);
        expect(await files.readSession(copy.path)).toMatchObject({
          id: copy.id,
          cwd: project,
          parentSessionPath: source.path,
        });
        expect(await rows.get(fork.id)).toMatchObject({
          origin: 'app',
          parentSessionPath: source.path,
          messageCount: 3,
        });
        expect(await cards(fork.id)).toEqual([source.answer, source.other].sort());
        expect(await rows.pendingCopies()).toEqual([]);
        expect(await rows.all()).toHaveLength(2);
      });

      it('fails visibly when the cards cannot be written, leaving neither a file nor a row, and a retry copies them', async () => {
        const source = await engineSession();
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          await disk.reconcile();
        });
        await failCards();
        try {
          await expect(disk.fork(source.id)).rejects.toThrow('Simulated SQLite IO error');
        } finally {
          await db.db.exec('DROP TRIGGER fail_copy');
        }
        expect(existsSync(copy.path)).toBe(false);
        expect(existsSync(copy.staged)).toBe(false);
        await disk.reconcile();
        expect(await rows.get(copy.id)).toBeUndefined();
        expect(await rows.pendingCopies()).toEqual([]);
        expect(await cards(source.id)).toEqual([source.answer, source.other].sort());

        const retry = (await disk.fork(source.id)) as unknown as ThreadRow;
        expect(await rows.get(retry.id)).toMatchObject({ origin: 'app' });
        expect(await cards(retry.id)).toEqual([source.answer, source.other].sort());
      });

      it.runIf(posix)('lists no session when the staged file of a failed copy cannot be removed either', async () => {
        const source = await engineSession();
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          chmodSync(dirname(made.staged), 0o555);
        });
        await failCards();
        try {
          await expect(disk.fork(source.id)).rejects.toThrow('Simulated SQLite IO error');
        } finally {
          await db.db.exec('DROP TRIGGER fail_copy');
          chmodSync(dirname(copy.staged), 0o755);
        }
        // It stays in the staging folder, which no scan lists.
        expect(existsSync(copy.staged)).toBe(true);
        expect(existsSync(copy.path)).toBe(false);
        expect(await rows.pendingCopies()).toEqual([{ id: copy.id, staged: copy.staged, path: null }]);
        await disk.reconcile();
        expect(existsSync(copy.staged)).toBe(false);
        expect(existsSync(copy.path)).toBe(false);
        expect(await rows.get(copy.id)).toBeUndefined();
        expect(await rows.pendingCopies()).toEqual([]);
      });

      it('refuses to delete the source while it is copied, so the copy keeps its cards', async () => {
        const source = await engineSession();
        let refused: unknown;
        whileCopying(async () => {
          refused = await disk.remove(source.id).catch((error: unknown) => error);
        });
        const fork = (await disk.fork(source.id)) as unknown as ThreadRow;
        expect(refused).toBeInstanceOf(ConflictException);
        expect(await cards(fork.id)).toEqual([source.answer, source.other].sort());

        await disk.remove(source.id);
        expect(await rows.get(source.id)).toBeUndefined();
        expect(await cards(fork.id)).toEqual([source.answer, source.other].sort());
      });

      it('never replaces or removes a file already where the copy would be published', async () => {
        const source = await engineSession();
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          writeFileSync(made.path, 'not ours\n');
        });
        await expect(disk.fork(source.id)).rejects.toThrow('Another session file is already at');
        expect(readFileSync(copy.path, 'utf8')).toBe('not ours\n');
        expect(existsSync(copy.staged)).toBe(false);
        expect(await rows.get(copy.id)).toBeUndefined();
        expect(await rows.pendingCopies()).toEqual([]);
        expect(await cards(source.id)).toEqual([source.answer, source.other].sort());
      });

      it.runIf(posix)(
        'keeps a claimed copy journaled when its publication and the undo fail, and a retry publishes it',
        async () => {
          const source = await engineSession();
          let copy!: Copy;
          whileCopying(async (made) => {
            copy = made;
            chmodSync(forks(), 0o555);
          });
          await db.db.exec(
            "CREATE TEMP TRIGGER keep_copy BEFORE DELETE ON threads BEGIN SELECT RAISE(ABORT, 'Simulated SQLite IO error'); END;",
          );
          try {
            await expect(disk.fork(source.id)).rejects.toBeInstanceOf(ConflictException);
          } finally {
            chmodSync(forks(), 0o755);
            await db.db.exec('DROP TRIGGER keep_copy');
          }
          expect(existsSync(copy.path)).toBe(false);
          expect(await rows.get(copy.id)).toMatchObject({ origin: 'app' });
          expect(await rows.pendingCopies()).toMatchObject([
            { id: copy.id, staged: copy.staged, path: copy.path, proof: { id: copy.id } },
          ]);

          expect(await disk.retryCopies()).toEqual(new Set());
          expect(await rows.pendingCopies()).toEqual([]);
          expect(existsSync(copy.staged)).toBe(false);
          expect(await files.readSession(copy.path)).toMatchObject({ id: copy.id, parentSessionPath: source.path });
          await disk.reconcile();
          expect(await rows.get(copy.id)).toMatchObject({ origin: 'app', messageCount: 3 });
          expect(await cards(copy.id)).toEqual([source.answer, source.other].sort());
        },
      );

      it('leaves a thread under the copy’s ID as it was, also one being deleted', async () => {
        const source = await engineSession();
        const other = join(base, 'other.jsonl');
        writeFileSync(other, '{}\n');
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          await rows.insertDraft({ id: made.id, sessionPath: other, cwd: project, baseCommit: null });
          await rows.addEngineDisplay(made.id, new Map([['kept', card('k', 'KEPT')]]));
        });
        await expect(disk.fork(source.id)).rejects.toBeInstanceOf(ConflictException);
        expect(await rows.get(copy.id)).toMatchObject({ origin: 'app', sessionPath: other });
        expect(await cards(copy.id)).toEqual(['kept']);
        expect(existsSync(other)).toBe(true);
        expect(existsSync(copy.path)).toBe(false);
        expect(existsSync(copy.staged)).toBe(false);

        whileCopying(async (made) => {
          copy = made;
          await rows.insertDraft({ id: made.id, sessionPath: made.path, cwd: project, baseCommit: null });
          expect(await rows.beginDeletion((await rows.get(made.id)) as ThreadRow, 'delete')).toBe(true);
        });
        await expect(disk.fork(source.id)).rejects.toBeInstanceOf(ConflictException);
        expect(await rows.get(copy.id)).toMatchObject({ deleting: 'delete' });
        expect((await rows.engineDisplay(copy.id)).size).toBe(0);
        expect(existsSync(copy.path)).toBe(false);
        expect(await rows.pendingCopies()).toEqual([]);
      });
    });
  });
});
