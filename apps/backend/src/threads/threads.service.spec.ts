import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../db/database.service';
import type { MetaRepository } from '../db/meta.repository';
import type { ThreadsRepository } from '../db/threads.repository';
import { ThreadsService } from './threads.service';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { setupThreadStore } from './threads.testing';

vi.mock('../pi/load-pi', () => ({ loadPi: async () => await import('@earendil-works/pi-coding-agent') }));

let base: string;
let project: string;
let scratch: string;
let db: DatabaseService;
let rows: ThreadsRepository;
let meta: MetaRepository;
let service: ThreadsService;

beforeEach(async () => {
  ({ base, project, db, rows, meta } = await setupThreadStore());
  scratch = join(base, 'scratch');
  mkdirSync(scratch);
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
  let dispose: ReturnType<typeof vi.fn>;
  let release: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    protection = ThreadProtectionTesting.bypass();
    refreshBase = vi.fn(async () => undefined);
    open = vi.fn(async () => ({ threadId: 'plain' }));
    dispose = vi.fn();
    const createSession = (cwd: string, id: string) => ({ id, path: join(cwd, `${id}.jsonl`) });
    release = vi.spyOn(protection, 'release').mockResolvedValue();
    service = new ThreadsService(
      rows,
      { lastRun: () => undefined } as never,
      meta,
      { open, dispose, createSession, trashSession: () => 'trash', isBusy: () => false } as never,
      { gone: vi.fn(), listChanged: vi.fn(), touch: vi.fn(), stateOf: () => ({ activity: 'idle' }) } as never,
      {
        create: () => ({ path: scratch, branch: 'test', projectCwd: project, base: 'main' }),
        describe: () => undefined,
      } as never,
      { refreshBase, track: async () => undefined, headOf: () => null } as never,
      { defaultCwd: project } as never,
      protection,
    );
  });

  it('allows the picker and first prompt to bind the same draft file concurrently, but not different files', async () => {
    const threadId = 'draft';
    const bind = (file: string) =>
      service.sessionOpened(threadId, {
        threadId,
        sessionId: threadId,
        cwd: project,
        sessionFile: join(project, file),
        model: undefined,
        thinkingLevel: 'off',
      });
    await rows.insertDraft({ id: threadId, cwd: project, sessionPath: join(project, 'initial.jsonl') });
    await Promise.all([bind('assigned.jsonl'), bind('assigned.jsonl')]);
    expect(await service.sessionPathOf(threadId)).toBe(join(project, 'assigned.jsonl'));
    const attempts = await Promise.allSettled([bind('one.jsonl'), bind('two.jsonl')]);
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1);
  });

  it('finishes the model picker open before moving a draft into its worktree', async () => {
    await rows.insertDraft({ id: 'draft', cwd: project, sessionPath: join(project, 'draft.jsonl') });
    const preparation = deferred();
    const started = deferred();
    refreshBase.mockImplementationOnce(async () => {
      started.resolve();
      await preparation.promise;
    });
    open.mockImplementationOnce(async () => ({ threadId: 'draft', sessionFile: join(project, 'assigned.jsonl') }));
    service.useEngineGate((_id, work) => work());
    const picker = service.openSession('draft');
    await started.promise;
    const placement = service.place('draft', { worktree: {} });
    const duringMove = await service.prepareRun('draft', project).catch((error: unknown) => error);
    preparation.resolve();
    await Promise.all([picker, placement]);
    expect(duringMove).toBeInstanceOf(ConflictException);
    expect(dispose).toHaveBeenCalledAfter(open);
    expect(await service.prepareRun('draft', project)).toMatchObject({
      cwd: scratch,
      sessionPath: join(scratch, 'draft.jsonl'),
    });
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
