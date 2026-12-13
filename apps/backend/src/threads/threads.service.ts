import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Message } from '@ag-ui/core';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { buildSessionTree } from '@pi-kit/pi-adapter';
import { acpProvider } from '@pi-kit/protocol';
import type {
  NewLocal,
  NewWorktree,
  PatchThread,
  PatchWorkspace,
  SetThreadProtection,
  ThreadDetail,
  ThreadHarness,
  ThreadPlacement,
  ThreadProtection,
  ThreadSummary,
  WorktreeKeep,
  Workspace,
} from '@pi-kit/protocol';
import type { BackendConfig } from '../app/config';
import { RunPolicyScope } from '../pi/run-policy';
import { CONFIG } from '../app/config.token';
import { EventLogRepository } from '../db/event-log.repository';
import { MetaRepository } from '../db/meta.repository';
import { type ThreadRow, ThreadsRepository, type WorktreeFacts } from '../db/threads.repository';
import type { PiSessionEntry } from '@pi-kit/pi-adapter';
import { hydrateThread } from '../agui/thread-hydration';
import { engineTurns, importPath, legacyImport, stageEngineHistory, verifyPendingImport } from './engine-history';
import { type ImportedMessage, readTransferOrigin, readTree } from '../pi/session-files';
import { type NewPiSession, type PiThreadInfo, PiSessionService } from '../pi/pi-session.service';
import { WorktreeService } from '../worktree/worktree.service';
import { ThreadProtectionService } from '../pi/thread-protection.service';
import { normalizePrefix } from '../worktree/worktree-paths';
import { currentBranch } from './branch';
import { OutcomesService } from './outcomes.service';
import { workFolderOf } from './work-folder';
import { sessionMtime } from './session-files';
import { copiedDisplay } from './display-copy';
import { hasPersistedSession, sessionFileGone, sessionFilePresent, unavailableSession } from './session-presence';
import { contextPercent, lastAssistantLine, lastContext } from './thread-context';
import { type StateLookups, ThreadStatusService } from './thread-status.service';

export const RECONCILE_INTERVAL_MS = 30_000;

/** What a run needs to know about its thread before pi is opened. */
export interface RunTarget {
  cwd: string;
  sessionPath: string;
  title: string | undefined;
  /** The leaf the app moved to, if the session file has not changed. */
  leafId: string | undefined;
  /** The thread is one of a worktree's: pi opens its session in `cwd` even when the file names another folder (the worktree is gone). */
  inWorktree: boolean;
}

/**
 * Owns thread lifetime across engines. Reconciliation discovers Pi files, but SQLite
 * owns the binding, imported display history and any unfinished deletion.
 */
@Injectable()
export class ThreadsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ThreadsService.name);
  private readonly deletedListeners = new Set<
    (threadId: string, kind: ThreadHarness['kind']) => void | Promise<void>
  >();
  private readonly switching = new Set<string>();
  private engineGate?: (id: string, work: () => Promise<void>) => Promise<void>;
  private readonly deleting = new Map<string, Promise<boolean>>();
  private readonly checkingRemoval = new Set<string>();
  private readonly cleaning = new Set<string>();
  private readonly deletingListeners = new Set<(id: string) => Promise<void>>();
  private readonly agentAdmissions = new Map<string, number>();
  private readonly removedDuringScan = new Set<string>();
  /** Only in-flight opens: preparation is shared too, but settled session info is never cached here. */
  private readonly openingSessions = new Map<string, Promise<PiThreadInfo>>();
  private timer: NodeJS.Timeout | undefined;
  private reconciling: Promise<void> | undefined;
  /** Sessions the pi command line made before the first pass finished are the user's history, not news: they start out seen. */
  private firstPassDone = false;

  constructor(
    private readonly threads: ThreadsRepository,
    private readonly events: EventLogRepository,
    private readonly meta: MetaRepository,
    private readonly sessions: PiSessionService,
    private readonly status: ThreadStatusService,
    private readonly worktrees: WorktreeService,
    private readonly outcomes: OutcomesService,
    @Inject(CONFIG) private readonly config: BackendConfig,
    private readonly protection: ThreadProtectionService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.retryCleanups();
    // Never replay a destructive worktree choice after a crash. Its contents may have changed.
    for (const row of await this.threads.deletingThreads()) {
      try {
        await this.deleteThread(row.id, 'keep', row.deleting === 'missing');
      } catch (error) {
        this.logger.warn(`Could not finish deleting thread ${row.id}: ${error}`);
      }
    }
    // The folder the backend was started in is always offered, even before it has a session.
    await this.meta.touchWorkspace(this.config.defaultCwd, 0);
    // Not awaited: listening must not wait for a scan of every session file.
    void this.reconcile();
    // PI_KIT_RECONCILE_MS shortens the pass for the end-to-end tests, which write session files behind the app's back.
    const interval = Number(process.env['PI_KIT_RECONCILE_MS']) || RECONCILE_INTERVAL_MS;
    this.timer = setInterval(() => void this.reconcile(), interval);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ---- reads

  async list(options: { workspace?: string; includeArchived?: boolean }): Promise<ThreadSummary[]> {
    const lookups = await this.status.lookups();
    const learning = await this.meta.learningThreads();
    return await Promise.all(
      (await this.threads.list({ cwd: options.workspace, includeArchived: options.includeArchived })).map(
        async (row) => await this.summary(row, lookups, learning),
      ),
    );
  }

  /** The thread, and it counts as opened now. */
  async open(id: string): Promise<ThreadDetail> {
    const row = await this.require(id);
    await this.threads.touchOpened(id);
    // A commit made in the thread's folder while it is open is its outcome: the folder is watched for it.
    void this.outcomes.track(await this.workFolder(row));
    return await this.detail((await this.threads.get(id)) as ThreadRow);
  }

  /** The projects of the sidebar, in its order, each with its folder name, branch, flags and thread count. */
  async workspaces(): Promise<Workspace[]> {
    const counts = new Map<string, number>();
    for (const row of await this.threads.list()) counts.set(row.cwd, (counts.get(row.cwd) ?? 0) + 1);
    return await Promise.all(
      (await this.meta.listWorkspaces()).map(async (w) => ({
        instanceId: this.meta.instanceId,
        cwd: w.cwd,
        name: w.name,
        lastOpenedAt: w.lastOpenedAt,
        threadCount: counts.get(w.cwd) ?? 0,
        collapsed: w.collapsed,
        hidden: w.hidden,
        attendant: !w.attendantOff,
        agents: !w.agentsOff,
        branch: currentBranch(w.cwd),
        worktree: await this.worktrees.settingsOf(w.cwd),
      })),
    );
  }

  /** The user looked at the thread (opened it, or watched a run end in it). */
  async markSeen(id: string): Promise<void> {
    await this.require(id);
    await this.threads.markSeen(id);
    await this.status.touch(id);
  }

  /** A project's sidebar flags (folded, hidden, the attendant's and the background agents' opt-outs) and its worktree settings. */
  async patchWorkspace(patch: PatchWorkspace): Promise<Workspace[]> {
    const found = await this.meta.patchWorkspace(patch.cwd, {
      collapsed: patch.collapsed,
      hidden: patch.hidden,
      attendantOff: patch.attendant === undefined ? undefined : !patch.attendant,
      agentsOff: patch.agents === undefined ? undefined : !patch.agents,
    });
    if (!found) throw new NotFoundException(`Workspace ${patch.cwd} is not known.`);
    if (patch.worktree) {
      const w = patch.worktree;
      await this.meta.setWorktreeSettings(patch.cwd, {
        root: w.root,
        base: w.base,
        setup: w.setup,
        start: w.start,
        allowSwitch: w.allowBranchSwitch,
        carry: w.carryChanges,
        branchMode: w.branchMode,
        branchPrefix: w.branchPrefix === undefined ? undefined : normalizePrefix(w.branchPrefix),
        remove: w.removeFolder,
        scripts: w.setupScripts,
      });
    }
    this.status.listChanged();
    return await this.workspaces();
  }

  /**
   * Forget a project (Settings › Projects): it leaves the sidebar and the list of projects. Its threads, session files and folder stay where they are, and
   * so do its settings; opening the folder again (or a new thread in it) brings it back. A run in the folder has to end first.
   */
  async forgetWorkspace(cwd: string): Promise<Workspace[]> {
    if (!(await this.meta.listWorkspaces()).some((w) => w.cwd === cwd))
      throw new NotFoundException(`Workspace ${cwd} is not known.`);
    if ((await this.list({ workspace: cwd })).some((t) => t.running))
      throw new ConflictException('A run is going in this project. Stop it, then forget the project.');
    await this.meta.forgetWorkspace(cwd);
    this.status.listChanged();
    return await this.workspaces();
  }

  /** The order of the sidebar's project groups. */
  async orderWorkspaces(order: string[]): Promise<Workspace[]> {
    await this.meta.orderWorkspaces(order);
    this.status.listChanged();
    return await this.workspaces();
  }

  // ---- writes

  /**
   * A new thread in the project's folder, or, with `local`, in the folder on another branch (switched first), or, with `worktree`, in a git worktree
   * of it.
   */
  async create(
    cwd: string,
    title?: string,
    worktree?: NewWorktree,
    local?: NewLocal,
    options: {
      harness?: ThreadHarness;
      setup?: 'terminal' | 'skip';
      internal?: boolean;
      onId?: (threadId: string) => void | Promise<void>;
      id?: string;
    } = {},
  ): Promise<ThreadDetail> {
    const harness = options.harness ?? { kind: 'pi' };
    if (harness.kind !== 'pi') this.requireLocalEngine(harness);
    this.requireDirectory(cwd);
    const id = options.id ?? randomUUID();
    // The caller learns the id before the thread exists (a verification run marks it as one before anything can look at it).
    await options.onId?.(id);
    // The branch is switched before anything else is made; a refusal (dirty folder, held branch) leaves nothing behind.
    if (local) {
      await this.worktrees.switchLocal(cwd, local);
      await this.worktrees.runLocalSetup(cwd, local.setup);
    }
    const facts: WorktreeFacts | undefined = worktree
      ? await this.worktrees.create(cwd, {
          threadId: id,
          ...(title ? { title } : {}),
          request: worktree,
          ...(options.setup ? { setup: options.setup } : {}),
        })
      : undefined;
    let session: NewPiSession | undefined;
    try {
      if (harness.kind === 'pi') session = await this.sessions.createSession(facts?.path ?? cwd, id);
    } catch (error) {
      if (facts) await this.worktrees.discard(facts);
      throw error;
    }
    // Where the thread starts from: HEAD of the folder it works in; for a worktree its HEAD, which is the base branch's tip.
    const baseCommit = await this.outcomes.headOf(facts?.path ?? cwd);
    await this.threads.insertDraft({
      id: session?.id ?? id,
      sessionPath: session?.path ?? null,
      harness,
      cwd: facts?.path ?? cwd,
      title,
      baseCommit,
      ...(facts ? { worktree: facts } : {}),
    });
    void this.outcomes.track(facts?.path ?? cwd);
    const roomPath =
      options.internal && this.config.dataDir
        ? relative(resolve(this.config.dataDir, 'rooms'), resolve(cwd)).split(sep)
        : [];
    if (roomPath.length === 2 && roomPath[0] !== '..' && roomPath[1] === 'workspace')
      await this.meta.registerInternalWorkspace(cwd);
    else await this.meta.touchWorkspace(cwd, Date.now(), { passive: options.internal === true });
    this.status.listChanged();
    return await this.detail((await this.threads.get(session?.id ?? id)) as ThreadRow);
  }

  /**
   * Says where a thread that has no message yet runs (the Where row of the new-thread page): the folder on another branch, or a worktree. The empty thread
   * exists already when its page opens, so the choice is applied to it at the first Send: a worktree is made, the pi session is created again in its folder (pi keeps
   * a session under its folder), and the row moves there. A thread that has begun cannot move this way: that is a hand off.
   */
  async place(id: string, placement: ThreadPlacement): Promise<ThreadDetail> {
    const row = await this.require(id);
    if (
      row.messageCount > 0 ||
      row.acpSessionId ||
      row.freehandModel ||
      (row.sessionPath && existsSync(row.sessionPath)) ||
      row.worktreePath ||
      row.origin !== 'app'
    ) {
      throw new ConflictException(
        'This thread has begun, so its folder is fixed. Hand it off from the thread menu instead.',
      );
    }
    if ((await this.events.lastRun(id))?.status === 'running')
      throw new ConflictException('A run has started in this thread.');
    const cwd = row.cwd;
    if (placement.local) {
      await this.worktrees.switchLocal(cwd, placement.local);
      await this.worktrees.runLocalSetup(cwd, placement.local.setup);
    }
    if (placement.worktree) {
      const facts = await this.worktrees.create(cwd, {
        threadId: id,
        ...(row.title ? { title: row.title } : {}),
        request: placement.worktree,
      });
      let session: NewPiSession | undefined;
      try {
        if (row.sessionPath) {
          this.sessions.dispose(id);
          session = await this.sessions.createSession(facts.path, id);
        }
      } catch (error) {
        await this.worktrees.discard(facts);
        throw error;
      }
      await this.threads.relocateDraft(id, { sessionPath: session?.path ?? null, worktree: facts });
      await this.threads.setBase(id, await this.outcomes.headOf(facts.path), 'start');
      void this.outcomes.track(facts.path);
    } else if (placement.local) {
      // The checkout moved: the base the outcome is measured from is the branch's tip now.
      await this.threads.setBase(id, await this.outcomes.headOf(cwd), 'start');
    }
    this.status.listChanged();
    await this.status.touch(id);
    return await this.detail((await this.threads.get(id)) as ThreadRow);
  }

  private requireLocalEngine(harness: ThreadHarness): void {
    RunPolicyScope.assertLocal(this.config);
    if (harness.kind === 'acp' && !acpProvider(harness.agentId)) throw new BadRequestException('Unknown local agent.');
  }

  useEngineGate(gate: NonNullable<ThreadsService['engineGate']>): void {
    this.engineGate = gate;
  }

  private async engineTurns(id: string) {
    const events = await this.events.read(id);
    return engineTurns(hydrateThread(events.map(({ event }) => event)).messages);
  }

  async engineHistory(id: string): Promise<ImportedMessage[]> {
    return (await this.engineTurns(id)).map((turn) => turn.portable);
  }

  /** Cover the gap before a new or reactivated agent is visible in the database. */
  async withAgentAdmission<T>(id: string, work: () => Promise<T>): Promise<T> {
    // Completion may race the SQL claim. A refused claim leaves the child responsible for its final report.
    const claim = this.deleting.get(id);
    if ((claim && (await claim.catch(() => false))) || this.switching.has(id))
      throw new ConflictException('This thread is being deleted or changing engines.');
    this.agentAdmissions.set(id, (this.agentAdmissions.get(id) ?? 0) + 1);
    try {
      const row = await this.require(id);
      if (!row.sessionPath) throw new ConflictException('Background agents require Pi.');
      return await work();
    } finally {
      const remaining = (this.agentAdmissions.get(id) ?? 1) - 1;
      if (remaining) this.agentAdmissions.set(id, remaining);
      else this.agentAdmissions.delete(id);
    }
  }

  private async changeEngine(row: ThreadRow, harness: ThreadHarness): Promise<ThreadDetail> {
    this.requireLocalEngine(harness);
    const { id } = row;
    if (row.origin !== 'app' || !this.engineGate || this.deleting.has(id) || this.switching.has(id))
      throw new ConflictException('This thread cannot change engines.');
    if (
      row.harness.kind === harness.kind &&
      (harness.kind !== 'freehand' || (row.harness.kind === 'freehand' && row.harness.extended === harness.extended)) &&
      (harness.kind !== 'acp' || (row.harness.kind === 'acp' && row.harness.agentId === harness.agentId))
    )
      return this.detail(row);
    // Don't lock out a report from an already running child, even briefly.
    if ((await this.threads.hasActiveAgents(id)) || this.agentAdmissions.has(id))
      throw new ConflictException('Finish or stop background agents before changing engines.');
    if (this.checkingRemoval.has(id) || this.deleting.has(id) || this.switching.has(id))
      throw new ConflictException('This thread cannot change engines.');
    this.switching.add(id);
    try {
      // The composer opens Pi for the model picker on an empty draft. Let that read finish
      // before taking the run gate. New opens and prompts are blocked by the switching flag.
      // On the first open Pi can assign the draft a different file in sessionOpened().
      const opened = await this.openingSessions.get(id)?.catch(() => undefined);
      await this.engineGate(id, async () => {
        const current = await this.require(id);
        if (
          current.engineRevision !== row.engineRevision ||
          current.sessionCwd !== row.sessionCwd ||
          (current.sessionPath !== row.sessionPath && current.sessionPath !== opened?.sessionFile)
        )
          throw new ConflictException('The thread changed. Reopen it before choosing an engine.');
        row = current;
        if (this.sessions.isBusy(id) || (await this.status.stateOf(row)).activity !== 'idle')
          throw new ConflictException('Finish the current run or approval before changing engines.');
        if (await this.meta.isVerificationThread(id)) throw new ConflictException('A verification run requires Pi.');
        if (harness.kind !== 'pi') await this.protection.assertHostCapability(id, 'Local agents');
        this.requireDirectory(row.worktreePath ?? row.cwd);
        const history = await this.engineTurns(id);
        const piCount = row.sessionPath ? history.length : (row.piHistoryCount ?? 0);
        let path: string | null = null;
        let staged: Awaited<ReturnType<typeof stageEngineHistory>> | undefined;
        if (harness.kind === 'pi') {
          const pending = await this.threads.pendingImport(id);
          let parked = pending ? undefined : row.parkedSessionPath;
          if (parked && !(hasPersistedSession(row) ? await sessionFilePresent(parked) : existsSync(parked)))
            parked = undefined;
          path = pending?.path ?? parked ?? (await this.sessions.createSession(row.sessionCwd, id)).path;
          const added = history.slice(parked ? piCount : 0);
          if (!parked && !pending && added.length) path = importPath(path, id);
          if (added.length) staged = await stageEngineHistory(row, path, added, parked ? undefined : { pending });
          else if (pending) throw new ConflictException('The pending Pi import has no matching history.');
        }
        try {
          if (staged?.pending && !(await this.threads.rememberImport(id, staged.pending)))
            throw new ConflictException('The thread changed before the Pi import could start.');
          if (!(await this.threads.changeEngine(row, harness, path, piCount, staged)))
            throw new ConflictException('The thread changed. Reopen it before choosing an engine.');
        } finally {
          staged?.cleanup();
        }
        this.sessions.dispose(id);
      });
      this.status.listChanged();
      return this.detail(await this.require(id));
    } finally {
      this.switching.delete(id);
    }
  }

  async patch(id: string, patch: PatchThread): Promise<ThreadDetail> {
    const row = await this.require(id);
    if (patch.harness) {
      if (Object.keys(patch).length !== 1) throw new BadRequestException('Change the engine separately.');
      return this.changeEngine(row, patch.harness);
    }
    // Archiving can take the thread's worktree with it; a worktree with uncommitted changes is not removed unasked (409 before anything changes).
    if (patch.archived === true && patch.worktree === 'remove' && row.worktreePath)
      await this.worktrees.remove(row, { force: false });
    if (row.sessionPath && patch.title !== undefined && patch.title !== row.title) {
      const before = sessionMtime(row.sessionPath);
      // pi gets the name too, so `pi --resume` shows it. Without a file yet, it waits in our row.
      await this.sessions.setName(id, row.sessionPath, patch.title);
      // Our own write is not an external change: keep the replay log valid across it.
      const after = sessionMtime(row.sessionPath);
      if (before !== null && after !== null && row.logMtime !== null && row.logMtime >= before) {
        await this.threads.setLogMtime(id, after);
      }
    }
    await this.threads.update(id, { title: patch.title, pinned: patch.pinned, archived: patch.archived });
    this.status.listChanged();
    await this.status.touch(id);
    return await this.detail((await this.threads.get(id)) as ThreadRow);
  }

  /** Deletes the thread and its session file. A thread's worktree stays unless asked (`remove`, only when clean; `force`, whatever it holds). */
  async remove(id: string, worktree: WorktreeKeep | 'force' = 'keep'): Promise<void> {
    await this.deleteThread(id, worktree, false);
  }

  /** Do the fallible checks before excluding agent completion reports. The SQL claim
   * then checks the binding and foreground run again against concurrent admissions. */
  private async deleteThread(id: string, worktree: WorktreeKeep | 'force', missing: boolean): Promise<boolean> {
    if (this.switching.has(id)) throw new ConflictException('The thread is changing engines.');
    if (this.agentAdmissions.has(id))
      throw new ConflictException('A background agent is starting. Retry deletion shortly.');
    if (this.checkingRemoval.has(id) || this.deleting.has(id))
      throw new ConflictException('This thread is being deleted.');
    this.checkingRemoval.add(id);
    try {
      const row = await this.threads.get(id);
      if (!row) throw new NotFoundException(`Thread ${id} not found.`);
      const file = row.sessionPath ?? row.parkedSessionPath;
      if (missing && (!row.sessionPath || !(await sessionFileGone(row.sessionPath)))) {
        if (row.deleting === 'missing') await this.threads.cancelDeletion(id);
        return false;
      }
      if (!missing && file && hasPersistedSession(row)) await sessionFilePresent(file);
      if (row.worktreePath && worktree !== 'keep' && this.deletingListeners.size)
        await this.worktrees.assertRemovable(row, { force: worktree === 'force' });
      if (
        (await this.events.lastRun(id))?.status === 'running' ||
        (row.harness.kind !== 'pi' && (await this.status.stateOf(row)).activity !== 'idle')
      ) {
        if (missing) return false;
        throw new ConflictException('Stop the run before deleting the thread.');
      }

      let pending = await this.threads.pendingImport(id);
      if (!pending && !file && row.messageCount > 0) {
        // SessionManager allocates the path in memory. Inspect pre-journal files without opening them for writes.
        const candidate = importPath((await this.sessions.createSession(row.sessionCwd, id)).path, id);
        pending = await legacyImport(row, candidate, () => this.engineTurns(id));
      }
      if (pending) verifyPendingImport(pending);
      if (this.agentAdmissions.has(id))
        throw new ConflictException('A background agent is finishing. Retry deletion shortly.');
      const claim = this.threads.beginDeletion(row, missing ? 'missing' : 'delete');
      this.deleting.set(id, claim);
      if (!(await claim)) throw new ConflictException('The thread changed or a run started. Retry deletion shortly.');

      try {
        // Only stop work here. The original workspace and all history must survive a refusal.
        for (const listener of this.deletingListeners) await listener(id);
        this.sessions.dispose(id);
        await this.protection.release(`thread:${id}`);
        if (row.worktreePath && worktree !== 'keep') await this.worktrees.remove(row, { force: worktree === 'force' });
        this.sessions.dispose(id);
        if (missing) {
          // A sync client or CLI may have replaced the file while a child was stopping.
          if (!row.sessionPath || !(await sessionFileGone(row.sessionPath))) {
            await this.threads.cancelDeletion(id);
            return false;
          }
        } else {
          if (pending && verifyPendingImport(pending)) {
            if (this.sessions.trashSession(pending.path) === 'missing' && !(await sessionFileGone(pending.path)))
              throw unavailableSession();
          }
          if (file && file !== pending?.path) {
            const result = this.sessions.trashSession(file);
            if (result === 'missing' && hasPersistedSession(row) && !(await sessionFileGone(file)))
              throw unavailableSession();
          }
        }
      } catch (error) {
        await this.threads.cancelDeletion(id);
        throw error;
      }

      if (this.reconciling) this.removedDuringScan.add(id);
      // The transaction transfers responsibility from the parent to a durable cleanup record.
      await this.threads.delete(id);
      this.status.gone(id);
      this.status.listChanged();
      if (!(await this.finishCleanup(id, row.harness.kind)))
        throw new ConflictException('The thread was removed. Local cleanup is still pending and will be retried.');
      this.logger.log(`Deleted thread ${id}`);
      return true;
    } finally {
      this.checkingRemoval.delete(id);
      this.deleting.delete(id);
    }
  }

  /** All listeners are idempotent. A failed store must not prevent the others from cleaning up. */
  private async finishCleanup(id: string, kind: ThreadHarness['kind']): Promise<boolean> {
    if (this.cleaning.has(id)) return false;
    this.cleaning.add(id);
    try {
      // An earlier item in the retry batch may have taken long enough for this ID to be released and reused.
      if (!(await this.threads.cleanupPending(id, kind))) return true;
      const results = await Promise.allSettled([
        this.protection.forgetThread(id),
        ...[...this.deletedListeners].map(async (listener) => listener(id, kind)),
      ]);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      await this.threads.finishCleanup(id);
      return true;
    } catch (error) {
      this.logger.warn(`Will retry cleanup for deleted thread ${id}: ${error}`);
      return false;
    } finally {
      this.cleaning.delete(id);
    }
  }

  private async retryCleanups(): Promise<Set<string>> {
    const pending = new Set<string>();
    for (const { id, kind } of await this.threads.pendingCleanups()) {
      if (this.deleting.has(id) || !(await this.finishCleanup(id, kind))) pending.add(id);
    }
    return pending;
  }

  onDeleting(listener: (threadId: string) => Promise<void>): () => void {
    this.deletingListeners.add(listener);
    return () => this.deletingListeners.delete(listener);
  }

  onDeleted(listener: (threadId: string, kind: ThreadHarness['kind']) => void | Promise<void>): () => void {
    this.deletedListeners.add(listener);
    return () => this.deletedListeners.delete(listener);
  }

  /** The whole history into a new thread, or, with `entryId`, only the path from the root to that entry (the tree's "Fork to new thread"). */
  async fork(id: string, options: { cwd?: string; entryId?: string } = {}): Promise<ThreadDetail> {
    if (options.entryId) return await this.clone(id, options.entryId);
    const targetCwd = options.cwd;
    const row = await this.require(id);
    const cwd = targetCwd ?? row.cwd;
    this.requireDirectory(cwd);
    if (!row.sessionPath || !existsSync(row.sessionPath))
      throw new ConflictException('This thread has no messages to fork yet.');
    return await this.adopt(await this.sessions.forkSession(row.sessionPath, cwd), row);
  }

  async clone(id: string, entryId?: string): Promise<ThreadDetail> {
    const row = await this.require(id);
    if (!row.sessionPath || !existsSync(row.sessionPath))
      throw new ConflictException('This thread has no messages to clone yet.');
    let session: NewPiSession;
    try {
      session = await this.sessions.cloneSession(row.sessionPath, entryId);
    } catch (error) {
      if (error instanceof Error && /not found/i.test(error.message)) throw new NotFoundException(error.message);
      throw error;
    }
    return await this.adopt(session, row);
  }

  /**
   * `/import`: the history of a session file anywhere on disk becomes a new thread in `cwd`. pi's own import copies the
   * file under its old session id, which would be a second thread with the same id here; a fork writes a new session in
   * `cwd`'s session folder with a fresh id and keeps the source as its parent.
   */
  async importFrom(path: string, cwd: string): Promise<ThreadDetail> {
    this.requireDirectory(cwd);
    if (!existsSync(path) || !statSync(path).isFile())
      throw new BadRequestException(`There is no session file at ${path}.`);
    let session: NewPiSession;
    try {
      session = await this.sessions.forkSession(path, cwd);
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(
        `That file is not a pi session: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return await this.adopt(session, { sessionPath: path });
  }

  /** `POST /api/workspaces`: a folder the user opened becomes a known workspace. */
  async addWorkspace(cwd: string): Promise<void> {
    this.requireDirectory(cwd);
    await this.meta.touchWorkspace(cwd);
    this.status.listChanged();
  }

  /** A session file pi wrote becomes a thread; `source` is the thread or file it was copied from. */
  async adopt(session: NewPiSession, source?: Pick<ThreadRow, 'sessionPath'> & { id?: string }): Promise<ThreadDetail> {
    try {
      const sourceId =
        source && (source.id ?? (await this.threads.all()).find((row) => row.sessionPath === source.sessionPath)?.id);
      // Checked before the protection is copied, so a thread of another file under the ID keeps its own.
      const indexed = await this.threads.get(session.id);
      if (indexed && indexed.sessionPath !== session.path)
        throw new ConflictException('The session ID already belongs to another file.');
      if (indexed?.deleting) throw new ConflictException('The copy was deleted while it was being made.');
      if (sourceId) await this.protection.copy(sourceId, session.id);
      // Tool cards an engine switch imported live beside pi's text, in our database: the copy gets those of the entries it holds.
      const display = sourceId ? await this.threads.engineDisplay(sourceId) : new Map<string, Message[]>();
      let copied = new Map<string, Message[]>();
      if (display.size && source?.sessionPath) {
        const [from, to] = await Promise.all([readTree(source.sessionPath), readTree(session.path)]);
        copied = copiedDisplay(display, from.entries, to.entries);
      }
      // Reconciliation may have indexed the new file as the command line's while the SDK was making the copy: claimed with its cards in one step.
      const claimed = await this.threads.claimCopy(
        {
          id: session.id,
          sessionPath: session.path,
          cwd: session.cwd,
          parentSessionPath: source?.sessionPath ?? undefined,
        },
        copied,
      );
      if (!claimed) throw new ConflictException('The session ID already belongs to another thread.');
    } catch (error) {
      if (!source) throw error;
      // A copy that is not a whole thread is not kept: a scan would list its file as a CLI session without its cards.
      const removed = await this.discardCopy(session);
      if (error instanceof HttpException) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new ConflictException(
        removed
          ? `The copy was not kept: ${reason}. Try again.`
          : `The copy was not kept: ${reason}. Its file ${session.path} could not be removed.`,
      );
    }
    const baseCommit = await this.outcomes.headOf(session.cwd);
    await this.threads.setBase(session.id, baseCommit, baseCommit ? 'start' : 'none');
    await this.meta.touchWorkspace(session.cwd);
    // pi has written the file already; pick up its counts, name and preview.
    await this.reconcile();
    return await this.detail((await this.threads.get(session.id)) as ThreadRow);
  }

  /** Removes the file of a copy that did not become a thread, and its protection unless a thread of another file holds the ID. */
  private async discardCopy(session: NewPiSession): Promise<boolean> {
    try {
      this.sessions.trashSession(session.path);
    } catch (error) {
      this.logger.warn(
        `Unfinished copy ${session.path} not removed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
    try {
      const row = await this.threads.get(session.id);
      if (!row || (row.sessionPath === session.path && !row.deleting)) await this.protection.forgetThread(session.id);
    } catch (error) {
      this.logger.warn(
        `Protection of unfinished copy ${session.id} not cleared: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return true;
  }

  // ---- sessions

  /**
   * Opens the thread's pi session (extensions loaded, MCP servers connecting) without running anything: the
   * command list, the model picker and the token meter need it before the first prompt.
   */
  async openSession(id: string): Promise<PiThreadInfo> {
    const row = await this.require(id);
    if (this.deleting.has(id) || (this.checkingRemoval.has(id) && !this.agentAdmissions.has(id)))
      throw new ConflictException('This thread is being deleted.');
    if (!row.sessionPath) throw new ConflictException('This thread does not use Pi.');
    // Every caller is admitted, including callers joining an open and reads of an already-open session.
    await this.protection.assertAdmitted(id);
    const { generation } = await this.protection.binding(id);
    if (this.switching.has(id)) throw new ConflictException('The thread is changing engines.');
    let pending = this.openingSessions.get(id);
    if (!pending) {
      pending = (async () => {
        const target = await this.prepareRun(id, row.cwd, { open: true });
        const info = await this.sessions.open(id, {
          cwd: target.cwd,
          sessionPath: target.sessionPath,
          title: target.title,
          leafId: target.leafId,
          ...(target.inWorktree ? { forceCwd: true } : {}),
        });
        await this.sessionOpened(id, info);
        return info;
      })().finally(() => this.openingSessions.delete(id));
      this.openingSessions.set(id, pending);
    }
    const info = await pending;
    // Deletion or a protection change may have happened while preparation/session creation waited.
    if (this.deleting.has(id) || !(await this.threads.get(id)))
      throw new ConflictException('This thread is being deleted.');
    await this.protection.assertGeneration(id, generation);
    return info;
  }

  /** Throws a 404 for a thread the app does not know. */
  async assertExists(id: string): Promise<void> {
    await this.require(id);
  }

  async protectionOf(id: string): Promise<ThreadProtection> {
    await this.require(id);
    return await this.protection.status(id);
  }

  /** Changes the mode of an idle thread: its open session closes, and the next run starts in the new mode. */
  async setProtection(id: string, change: SetThreadProtection): Promise<ThreadProtection> {
    const row = await this.require(id);
    if (row.harness.kind !== 'pi') throw new ConflictException('External agents cannot use Pi sandbox settings.');
    if ((await this.events.lastRun(id))?.status === 'running' || this.sessions.isBusy(id))
      throw new ConflictException('Stop this thread before changing its protection.');
    return await this.protection.set(id, await this.workFolder(row), change, () => this.sessions.dispose(id));
  }

  /** The folder the thread works in, if the thread exists: its worktree while it has one, else the project's folder. */
  async cwdOf(id: string): Promise<string> {
    return await this.workFolder(await this.require(id));
  }

  /** The worktree folders of the threads of a project (a trust answer for the project reaches them). */
  async worktreeFoldersOf(project: string): Promise<string[]> {
    return [
      ...new Set(
        (await this.threads.all())
          .filter((row) => row.cwd === project && row.worktreePath)
          .map((row) => row.worktreePath as string),
      ),
    ];
  }

  /** The project's folder the thread is listed under (the main checkout for a thread in a worktree). */
  async projectOf(id: string): Promise<string> {
    return (await this.require(id)).cwd;
  }

  /** Where pi runs for the row: the worktree folder while it exists; a worktree that was deleted by hand is forgotten and the project's folder takes over. */
  private async workFolder(row: ThreadRow): Promise<string> {
    if (row.harness.kind !== 'pi') return row.sessionCwd;
    if (row.worktreePath && !existsSync(row.worktreePath)) {
      await this.threads.clearWorktree(row.id);
      this.sessions.dispose(row.id);
      return row.cwd;
    }
    return workFolderOf(row);
  }

  /** The thread's pi session file (it may not exist yet for a thread without messages). */
  async sessionPathOf(id: string): Promise<string> {
    const path = (await this.require(id)).sessionPath;
    if (!path) throw new ConflictException('This thread has no Pi session file.');
    return path;
  }

  // ---- the session tree

  /** The session's entries and leaf for the graph; the thread's open session if there is one, else its file. */
  async treeSource(
    id: string,
  ): Promise<{ entries: PiSessionEntry[]; leafId: string | null; path: string | undefined }> {
    const row = await this.require(id);
    if (!row.sessionPath) throw new ConflictException('Only Pi threads have a session tree.');
    const valid = row.leafId !== null && row.leafMtime !== null && sessionMtime(row.sessionPath) === row.leafMtime;
    const source = await this.sessions.treeSource(id, row.sessionPath, valid ? (row.leafId ?? undefined) : undefined);
    const tree = buildSessionTree(source.entries, source.leafId);
    await this.threads.setForkCount(id, tree.forks, sessionMtime(row.sessionPath));
    return source;
  }

  async prepareAcpRun(id: string): Promise<ThreadRow> {
    return this.prepareLocalRun(id, 'acp');
  }

  async prepareLocalRun(id: string, kind: 'freehand' | 'acp'): Promise<ThreadRow> {
    const row = await this.require(id);
    if (row.harness.kind !== kind || this.deleting.has(id) || this.switching.has(id))
      throw new ConflictException('Unavailable local agent thread.');
    await this.protection.assertHostCapability(id, 'External agents');
    const cwd = row.worktreePath ?? row.cwd;
    if (cwd !== row.sessionCwd) throw new ConflictException('The original agent folder is unavailable.');
    this.requireDirectory(cwd);
    await this.outcomes.refreshBase(row);
    void this.outcomes.track(cwd);
    return row;
  }

  // ---- runs

  /**
   * Called when a run starts. A thread id the app has not seen (a client that makes up its own, or
   * `curl`) becomes a thread in `cwdHint`, with that id as its pi session id.
   */
  async prepareRun(threadId: string, cwdHint: string, options: { open?: boolean } = {}): Promise<RunTarget> {
    if (this.switching.has(threadId)) throw new ConflictException('The thread is changing engines.');
    if (this.deleting.has(threadId)) throw new ConflictException('This thread is being deleted.');
    let row = await this.threads.get(threadId);
    if (row?.deleting) throw new ConflictException('This thread is being deleted.');
    if (row && !row.sessionPath) throw new ConflictException('This thread does not use Pi.');
    // A verification run is kept as a record after its scratch worktree is removed; without the worktree a run would fall back to the project's folder, which a verification never touches.
    if (
      row &&
      !options.open &&
      (await this.meta.isVerificationThread(threadId)) &&
      (!row.worktreePath || !existsSync(row.worktreePath))
    ) {
      throw new ConflictException(
        'This thread replayed a skill in a scratch worktree that is removed now, so it cannot run again. It stays as the record of that run.',
      );
    }
    if (!row) {
      this.requireDirectory(cwdHint);
      const session = await this.sessions.createSession(cwdHint, threadId);
      await this.threads.insertDraft({
        id: session.id,
        sessionPath: session.path,
        cwd: cwdHint,
        baseCommit: await this.outcomes.headOf(cwdHint),
      });
      await this.meta.touchWorkspace(cwdHint);
      row = (await this.threads.get(threadId)) as ThreadRow;
    } else {
      // A thread that had no message yet starts from the folder as it is when the work begins, not as it was when the empty thread was made.
      await this.outcomes.refreshBase(row);
    }
    if (!row.sessionPath) throw new ConflictException('This thread does not use Pi.');
    // A deletion may have run while this waited above.
    if (this.deleting.has(threadId) || !(await this.threads.get(threadId)))
      throw new ConflictException('This thread is being deleted.');
    void this.outcomes.track(await this.workFolder(row));
    // pi persists a leaf only by appending an entry; the one the app moved to counts while the file is as we left it.
    const leafValid = row.leafId !== null && row.leafMtime !== null && sessionMtime(row.sessionPath) === row.leafMtime;
    return {
      cwd: await this.workFolder(row),
      sessionPath: row.sessionPath,
      title: row.title ?? undefined,
      leafId: leafValid ? (row.leafId ?? undefined) : undefined,
      inWorktree: (await this.workFolder(row)) !== row.sessionCwd,
    };
  }

  /** pi may put a session that did not exist yet at a different path than the one we computed earlier. */
  async sessionOpened(threadId: string, info: PiThreadInfo): Promise<void> {
    const row = await this.threads.get(threadId);
    if (
      row?.sessionPath &&
      !row.deleting &&
      !this.deleting.has(threadId) &&
      info.sessionFile &&
      info.sessionFile !== row.sessionPath
    ) {
      await this.threads.setSessionPath(threadId, info.sessionFile);
    }
  }

  // ---- reconcile

  /** One pass at a time; a call during a pass joins it. */
  reconcile(): Promise<void> {
    this.reconciling ??= this.runReconcile()
      .catch((error) => this.logger.warn(`Reconcile failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => (this.reconciling = undefined));
    return this.reconciling;
  }

  private async runReconcile(): Promise<void> {
    this.removedDuringScan.clear();
    const cleanupPending = await this.retryCleanups();
    const started = performance.now();
    this.logger.debug('Reconcile scan begin');
    // Only files that are new or moved since the last pass were read; the rest is the index's memory.
    const scan = await this.sessions.scanSessions();
    const scanned = performance.now();
    const scanMs = Math.round(scanned - started);
    this.logger.debug(`Reconcile scan end (${scanMs} ms); upsert begin`);
    const infos = scan.all;
    const seen = new Set<string>();
    let added = 0;
    const lastOpened = new Map<string, number>();
    const changed = new Set(scan.changed);
    // A worktree is not a project: its sessions count for the project it belongs to.
    const projectOfFolder = new Map<string, string>();
    for (const row of await this.threads.all()) {
      if (row.sessionCwd !== row.cwd) projectOfFolder.set(row.sessionCwd, row.cwd);
      if (row.worktreePath) projectOfFolder.set(row.worktreePath, row.cwd);
    }
    for (const info of infos) {
      seen.add(info.id);
      if (cleanupPending.has(info.id) || this.deleting.has(info.id) || this.removedDuringScan.has(info.id)) continue;
      const project = projectOfFolder.get(info.cwd) ?? info.cwd;
      lastOpened.set(project, Math.max(lastOpened.get(project) ?? 0, info.modified));
      if (!changed.has(info)) continue;
      const result = await this.threads.upsertFromSession(
        {
          id: info.id,
          sessionPath: info.path,
          cwd: info.cwd,
          title: info.name,
          preview: info.firstMessage,
          parentSessionPath: info.parentSessionPath,
          messageCount: info.messageCount,
          createdAt: info.created,
          updatedAt: info.modified,
        },
        this.firstPassDone ? null : Date.now(),
      );
      if (result === 'inserted') added += 1;
    }
    for (const [cwd, at] of lastOpened) await this.meta.touchWorkspace(cwd, at, { passive: true });

    // A session file that vanished (deleted with the CLI, say) takes its thread with it. A thread
    // that never had a file is a draft and stays.
    let removed = 0;
    for (const row of await this.threads.all()) {
      if (!row.sessionPath || seen.has(row.id) || !hasPersistedSession(row)) continue;
      if (
        this.checkingRemoval.has(row.id) ||
        this.deleting.has(row.id) ||
        this.switching.has(row.id) ||
        this.agentAdmissions.has(row.id) ||
        row.deleting
      )
        continue;
      try {
        if (await this.deleteThread(row.id, 'keep', true)) removed += 1;
      } catch (error) {
        this.logger.warn(`Could not reconcile missing session ${row.id}: ${error}`);
      }
    }
    const changedFiles = added > 0 || removed > 0 || scan.read > 0;
    // Threads and projects are in the table now: tell the sidebars before the slower measuring below (a first pass over many sessions takes a while).
    if (changedFiles) this.status.listChanged();
    const upserted = performance.now();
    const upsertMs = Math.round(upserted - scanned);
    this.logger.debug(`Reconcile upsert end (${upsertMs} ms); measure begin`);
    await this.refreshForkCountsAndContexts();
    this.firstPassDone = true;
    const measured = performance.now();
    const measureMs = Math.round(measured - upserted);
    this.logger.debug(`Reconcile measure end (${measureMs} ms); status begin`);
    // The file facts of many threads may have moved (a message count, a change from the CLI, a context share): push what changed.
    await this.status.touchAll();
    const finished = performance.now();
    const statusMs = Math.round(finished - measured);
    const elapsedMs = Math.round(finished - started);
    this.logger.debug(`Reconcile status end (${statusMs} ms); complete (${elapsedMs} ms)`);
    // Preserve quiet unchanged passes, but expose slow passes even if no file changed. These are wall
    // durations, not proof of event-loop blockage; async filesystem waits contribute as well.
    if (changedFiles || elapsedMs >= 1000) {
      this.logger.log(
        `Reconciled ${infos.length} sessions in ${elapsedMs} ms (scan ${scanMs}, upsert ${upsertMs}, measure ${measureMs}, status ${statusMs} ms; read ${scan.read}, +${added}, -${removed})`,
      );
    }
    // Worktree folders that were left for a week after a hand off go when they are due (Remove the folder: after 7 days).
    void this.worktrees
      .sweep()
      .catch((error) => this.logger.warn(`Worktree sweep: ${error instanceof Error ? error.message : String(error)}`));
    // A thread that began before the base commit was kept gets an estimate, once: in the background, one git call at a time.
    void this.outcomes
      .estimateBases()
      .catch((error) => this.logger.warn(`Base commits: ${error instanceof Error ? error.message : String(error)}`));
  }

  /**
   * The sidebar's "N forks" needs the tree of every thread, which the session list does not carry, and its context gauge needs the last response
   * of every thread: both come from one read of the session file. A file is read again only when it changed since its numbers were
   * made, one at a time with a breather in between so a first pass over many sessions does not hold up requests. An open session keeps its own
   * numbers current (runs, navigation) and pi knows its context.
   */
  private async refreshForkCountsAndContexts(): Promise<void> {
    for (const row of await this.threads.all()) {
      if (!row.sessionPath) continue;
      const mtime = await stat(row.sessionPath).then(
        (info) => Math.floor(info.mtimeMs),
        () => null,
      );
      if (mtime === null) continue;
      const forksCurrent = row.forkCountAt === mtime;
      const contextCurrent = row.contextAt === mtime;
      const lineCurrent = row.lastLineAt === mtime;
      if (forksCurrent && contextCurrent && lineCurrent) continue;
      if (this.sessions.has(row.id)) {
        if (!contextCurrent) await this.threads.setContext(row.id, this.sessions.contextShare(row.id), mtime);
        if (!lineCurrent) {
          const tree = this.sessions.openTree(row.id);
          if (tree) await this.threads.setLastLine(row.id, lastAssistantLine(tree.entries, tree.leafId), mtime);
        }
        continue;
      }
      try {
        const source = await this.sessions.treeSource(row.id, row.sessionPath);
        if (!forksCurrent)
          await this.threads.setForkCount(row.id, buildSessionTree(source.entries, source.leafId).forks, mtime);
        if (!contextCurrent) {
          const sample = lastContext(source.entries, source.leafId);
          const pct = sample
            ? contextPercent(sample.tokens, await this.sessions.modelWindow(sample.provider, sample.model))
            : null;
          await this.threads.setContext(row.id, pct, mtime);
        }
        if (!lineCurrent)
          await this.threads.setLastLine(row.id, lastAssistantLine(source.entries, source.leafId), mtime);
      } catch (error) {
        this.logger.warn(
          `Fork count and context of ${row.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        await this.threads.setForkCount(row.id, row.forkCount, mtime);
        await this.threads.setContext(row.id, row.contextPct, mtime);
        await this.threads.setLastLine(row.id, row.lastLine, mtime);
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  // ---- mapping

  private async summary(
    row: ThreadRow,
    lookups?: StateLookups,
    learning?: Record<string, string>,
  ): Promise<ThreadSummary> {
    const parent = row.parentSessionPath ? await this.threads.getBySessionPath(row.parentSessionPath) : undefined;
    const state = await this.status.stateOf(row, lookups);
    const sourceThreadId = (learning ?? (await this.meta.learningThreads()))[row.id];
    return {
      instanceId: this.meta.instanceId,
      harness: row.harness,
      ...(row.freehandModel ? { freehandModel: row.freehandModel } : {}),
      ...(row.harness.kind === 'acp' ? this.status.harnessState(row.id) : {}),
      id: row.id,
      cwd: row.cwd,
      title: row.title,
      preview: row.preview,
      lastLine: row.lastLine,
      pinned: row.pinned,
      archived: row.archived,
      origin: row.origin,
      messageCount: row.messageCount,
      running: state.activity === 'running',
      waiting: state.activity === 'waiting',
      lastRun: state.lastRun,
      parentThreadId: parent?.id ?? null,
      ...(sourceThreadId ? { learning: { sourceThreadId } } : {}),
      ...(this.worktrees.describe(row) ? { worktree: this.worktrees.describe(row) } : {}),
      forkCount: row.forkCount,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastOpenedAt: row.lastOpenedAt,
      state,
    };
  }

  async find(id: string): Promise<ThreadDetail | undefined> {
    const row = await this.threads.get(id);
    return row && (await this.detail(row));
  }

  private async detail(row: ThreadRow): Promise<ThreadDetail> {
    const [summary, transferOrigin] = await Promise.all([
      this.summary(row),
      row.sessionPath ? readTransferOrigin(row.sessionPath) : undefined,
    ]);
    return { ...summary, sessionPath: row.sessionPath, transferOrigin };
  }

  private async require(id: string): Promise<ThreadRow> {
    const row = await this.threads.get(id);
    if (!row) throw new NotFoundException(`Thread ${id} not found.`);
    if (row.deleting) throw new ConflictException('This thread is being deleted.');
    return row;
  }

  requireDirectory(cwd: string): void {
    if (!isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
      throw new BadRequestException(`${cwd} is not an existing absolute folder.`);
    }
  }
}
