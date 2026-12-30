import { RedactionService } from '../db/redaction.service';
import { SavedHistory, portableHistory } from './saved-history';
import { EventType, type BaseEvent, type RunStartedEvent } from '@ag-ui/core';
import { CloudAcpSession } from '../cloud-host/cloud-acp-session';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Message } from '@ag-ui/core';
import {
  BadRequestException,
  ConflictException,
  GoneException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { buildSessionTree, messagesSnapshot } from '@pi-kit/pi-adapter';
import { localAcpAgent } from '@pi-kit/service-host';
import { harnessKey } from '@pi-kit/protocol';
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
import type { OpenTarget } from '../pi/session-lifecycle';
import { CONFIG } from '../app/config.token';
import { EventLogRepository } from '../db/event-log.repository';
import { MetaRepository } from '../db/meta.repository';
import { type PendingCopy, type ThreadRow, ThreadsRepository, type WorktreeFacts } from '../db/threads.repository';
import {
  assertSessionIdentity,
  sessionProof,
  type SessionProof,
  SessionChanged,
  verifySession,
} from '../pi/session-identity';
import { removalFiles, removeSessions, restoreSessions, retireSessions } from './session-removal';
import type { PiSessionEntry } from '@pi-kit/pi-adapter';
import { hydrateThread } from '../agui/thread-hydration';
import { transcriptFacts } from './transcript';
import { anchorPiHistory, inactivePaths } from './branched-history';
import {
  engineTurns,
  importPath,
  legacyImport,
  legacyImportProof,
  stageEngineHistory,
  UnverifiedImport,
  verifyPendingImport,
} from './engine-history';
import { discardStaged, publishStaged, readTransferOrigin, readTree } from '../pi/session-files';
import { type NewPiSession, type PiThreadInfo, PiSessionService } from '../pi/pi-session.service';
import { WorktreeService } from '../worktree/worktree.service';
import { ThreadProtectionService } from '../pi/thread-protection.service';
import { normalizePrefix } from '../worktree/worktree-paths';
import { currentBranch } from './branch';
import { OutcomesService } from './outcomes.service';
import { workFolderOf } from './work-folder';
import { copiedDisplay, type CopySource } from './display-copy';
import {
  hasPersistedSession,
  sessionFileGone,
  sessionFilePresent,
  sessionMtime,
  unavailableSession,
} from './session-files';
import { contextPercent, lastAssistantLine, lastContext } from './thread-context';
import { type StateLookups, ThreadStatusService } from './thread-status.service';

export const RECONCILE_INTERVAL_MS = 30_000;

/** What a run needs to know about its thread before pi is opened. */
export interface RunTarget extends OpenTarget {
  sessionPath: string;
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
  private readonly treeEdits = new Set<string>();
  private runActive?: (id: string) => boolean;
  private engineGate?: (id: string, work: () => Promise<void>) => Promise<void>;
  private readonly deleting = new Map<string, Promise<boolean>>();
  private readonly checkingRemoval = new Set<string>();
  private readonly deferredDeliveries = new Map<string, (() => Promise<void>)[]>();
  private readonly deferredIndex = new Set<string>();
  private readonly cleaning = new Set<string>();
  private readonly deletingListeners = new Set<(id: string) => Promise<void>>();
  private readonly agentAdmissions = new Map<string, number>();
  private readonly removedDuringScan = new Set<string>();
  /**
   * Threads being copied, and copies until they are published: neither may be deleted or change engines meanwhile.
   * Counted, so two copies of one thread do not end each other's hold.
   */
  private readonly copying = new Map<string, number>();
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
    @Optional() private readonly redaction?: RedactionService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.retryCleanups();
    for (const row of await this.threads.deletingThreads()) await this.retryDeletion(row);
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
    if (harness.kind === 'acp' && options.id && !worktree && !local && RunPolicyScope.current()?.cloudAgent) {
      CloudAcpSession.require(this.config.dataDir, options.id, cwd, harness.agentId);
    } else if (harness.kind !== 'pi') this.requireLocalEngine(harness);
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
    return this.changeSession(id, 'folder', () => this.placeDraft(id, placement));
  }

  private async placeDraft(id: string, placement: ThreadPlacement): Promise<void> {
    const row = await this.require(id);
    if (
      row.messageCount > 0 ||
      row.acpSessionId ||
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
  }

  // The model picker may still be opening the old session when the user changes a draft's
  // folder or engine. Drain that open before taking the run gate. Block new opens and prompts
  // until the replacement is published, even if preparing the old session failed.
  private async changeSession(
    id: string,
    change: 'folder' | 'engine',
    work: (opened: PiThreadInfo | undefined) => Promise<void>,
  ): Promise<ThreadDetail> {
    if (
      !this.engineGate ||
      this.copying.has(id) ||
      this.treeEdits.has(id) ||
      this.checkingRemoval.has(id) ||
      this.deleting.has(id) ||
      this.switching.has(id)
    )
      throw new ConflictException(`This thread cannot change its ${change}.`);
    this.switching.add(id);
    try {
      const opened = await this.openingSessions.get(id)?.catch(() => undefined);
      await this.engineGate(id, () => work(opened));
      this.status.listChanged();
      if (change === 'folder') await this.status.touch(id);
      return this.detail(await this.require(id));
    } finally {
      this.switching.delete(id);
    }
  }

  private requireLocalEngine(harness: ThreadHarness): void {
    RunPolicyScope.assertLocal(this.config);
    if (harness.kind === 'acp' && !localAcpAgent(this.config.dataDir, harness.agentId))
      throw new BadRequestException('Unknown local agent.');
  }

  useEngineGate(gate: NonNullable<ThreadsService['engineGate']>, runActive?: (id: string) => boolean): void {
    this.engineGate = gate;
    this.runActive = runActive;
  }

  /** Tree edits and foreground runs claim the same thread synchronously, before their first await. */
  assertTreeIdle(id: string): void {
    if (this.treeEdits.has(id)) throw new ConflictException('This thread is changing its tree.');
  }

  /** Keep a native tree operation on the same session through open, navigation and snapshot publication. */
  async editNativeTree<T>(id: string, work: () => Promise<T>): Promise<T> {
    if (
      this.runActive?.(id) ||
      this.switching.has(id) ||
      this.treeEdits.has(id) ||
      this.checkingRemoval.has(id) ||
      this.deleting.has(id)
    )
      throw new ConflictException('This thread cannot change its tree right now.');
    this.treeEdits.add(id);
    try {
      await this.openSession(id);
      return await work();
    } finally {
      this.treeEdits.delete(id);
    }
  }

  historyBinding(id: string) {
    return this.require(id);
  }

  async savedHistory(row: ThreadRow) {
    return new SavedHistory(
      row,
      await this.transcript(row.id),
      await this.threads.branchPaths(row.id),
      this.redaction?.extraPatterns(),
    );
  }

  /** Select a saved path under the same exclusion as an engine change. Retire the old live session after commit. */
  async selectPath(id: string, turn: string, revision?: string): Promise<void> {
    RunPolicyScope.assertLocal(this.config);
    await this.changeSession(id, 'engine', async () => {
      const row = await this.require(id);
      if (row.sessionPath || row.origin !== 'app' || (await this.status.stateOf(row)).activity !== 'idle')
        throw new ConflictException('This thread cannot change paths now.');
      await this.protection.assertHostCapability(id, 'External agents');
      const { messages, saved } = (await this.savedHistory(row)).select(turn, revision);
      const runId = 'path-' + randomUUID();
      const events = [
        { type: EventType.RUN_STARTED, threadId: id, runId },
        messagesSnapshot(messages),
        { type: EventType.RUN_FINISHED, threadId: id, runId, outcome: { type: 'success' } },
      ] as BaseEvent[];
      await this.threads.publishPath(row, saved, null, async () => {
        await this.events.appendMany(id, runId, events);
        await this.threads.recordRunEnd(id, transcriptFacts(messages));
      });
    });
    await this.status.touch(id);
  }

  /** The saved active transcript, including streamed updates since the last snapshot. */
  async transcript(id: string): Promise<Message[]> {
    const events = await this.events.read(id);
    return hydrateThread(events.map(({ event }) => event)).messages;
  }

  async engineHistory(id: string) {
    return portableHistory(await this.transcript(id), this.redaction?.extraPatterns() ?? []);
  }

  /** The prompts whose run ended without finishing. If Pi was still opening, its file never got them. */
  private async failedPromptIds(id: string): Promise<Set<string>> {
    const unfinished = new Set(
      (await this.events.runsOf(id))
        .filter((run) => run.status === 'error' || run.status === 'aborted')
        .map((run) => run.runId),
    );
    const prompts = new Set<string>();
    for (const { runId, event } of await this.events.read(id)) {
      if (event.type !== EventType.RUN_STARTED || !runId || !unfinished.has(runId)) continue;
      for (const message of (event as RunStartedEvent).input?.messages ?? []) prompts.add(message.id);
    }
    return prompts;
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

  /** Never block an agent on a deletion that may itself be waiting for the agent to stop.
   * Capture its execution context so a refused deletion can resume the same report. */
  async withAgentDelivery(id: string, work: () => Promise<void>): Promise<void> {
    const waiting = this.deferredDeliveries.get(id);
    if (waiting) {
      waiting.push(AsyncLocalStorage.bind(work));
      return;
    }
    await this.withAgentAdmission(id, work);
  }

  private async changeEngine(row: ThreadRow, harness: ThreadHarness, recoverMissingPi = false): Promise<ThreadDetail> {
    this.requireLocalEngine(harness);
    const { id } = row;
    if (row.origin !== 'app' || !this.engineGate || this.deleting.has(id) || this.switching.has(id))
      throw new ConflictException('This thread cannot change engines.');
    if (harnessKey(row.harness) === harnessKey(harness)) return this.detail(row);
    // Don't lock out a report from an already running child, even briefly.
    if ((await this.threads.hasActiveAgents(id)) || this.agentAdmissions.has(id))
      throw new ConflictException('Finish or stop background agents before changing engines.');
    return this.changeSession(id, 'engine', async (opened) => {
      // On first open Pi can assign the draft a different file in sessionOpened().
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
      if (row.sessionPath && hasPersistedSession(row)) {
        if (!(await sessionFilePresent(row.sessionPath))) throw unavailableSession();
        assertSessionIdentity(row.sessionPath, id);
      }
      const transcript = await this.transcript(id);
      const history = engineTurns(transcript);
      const piCount = row.sessionPath ? history.length : (row.piHistoryCount ?? 0);
      // The branches Pi keeps in its own file stay selectable while another engine is active.
      let paths: Message[][] | undefined;
      let anchor: ThreadRow['piAnchor'];
      if (row.sessionPath) {
        const { entries } = await this.treeSource(id);
        const mcpApp = this.sessions.mcpAppLookup(id);
        anchor = anchorPiHistory(entries, history);
        paths = inactivePaths(entries, transcript, await this.threads.engineDisplay(id), mcpApp ? { mcpApp } : {});
        if (this.redaction) paths = await this.redaction.event(id, paths);
      }
      let path: string | null = null;
      let staged: Awaited<ReturnType<typeof stageEngineHistory>> | undefined;
      if (harness.kind === 'pi') {
        const pending = await this.threads.pendingImport(id);
        let parked = pending ? undefined : row.parkedSessionPath;
        if (
          parked &&
          !(row.piAnchor || hasPersistedSession(row) ? await sessionFilePresent(parked) : existsSync(parked))
        )
          parked = undefined;
        // A missing file in a readable folder permits explicit reconstruction. A changed
        // file or an offline volume must never silently discard the parked identity.
        if (!parked && row.piAnchor && !pending) {
          if (!row.parkedSessionPath) throw unavailableSession();
          if (!recoverMissingPi)
            throw new GoneException(
              'The original Pi session file is missing. You can rebuild from the saved conversation.',
            );
        }
        if (parked) assertSessionIdentity(parked, id);
        path = pending?.path ?? parked ?? (await this.sessions.createSession(row.sessionCwd, id)).path;
        const inactive = (await this.threads.branchPaths(id)).map(engineTurns);
        const patterns = (await this.redaction?.enabledForThread(id)) ? this.redaction?.extraPatterns() : undefined;
        // Validate the parked prefix by identity, even when both paths have the same number of turns.
        // Only a count describes a binding from before anchors, and it includes prompts Pi never took.
        const failedPrompts = parked && !row.piAnchor && piCount ? await this.failedPromptIds(id) : undefined;
        const branches =
          inactive.length || (parked && (piCount || row.piAnchor))
            ? { inactive, parkedTurns: parked ? piCount : 0, patterns, failedPrompts }
            : undefined;
        if (!parked && !pending && (branches || history.length)) path = importPath(path, id);
        if (branches || history.length)
          staged = await stageEngineHistory(
            parked ? row : { ...row, piAnchor: undefined },
            path,
            history,
            parked ? undefined : { pending },
            branches,
          );
        if (branches) paths = [];
        else if (!staged && pending) throw new ConflictException('The pending Pi import has no matching history.');
      }
      try {
        if (staged?.pending && !(await this.threads.rememberImport(id, staged.pending)))
          throw new ConflictException('The thread changed before the Pi import could start.');
        if (!(await this.threads.changeEngine(row, harness, path, piCount, staged, paths, anchor)))
          throw new ConflictException('The thread changed. Reopen it before choosing an engine.');
      } finally {
        staged?.cleanup();
      }
      this.sessions.dispose(id);
    });
  }

  async patch(id: string, patch: PatchThread): Promise<ThreadDetail> {
    const row = await this.require(id);
    if (patch.recoverMissingPi && patch.harness?.kind !== 'pi')
      throw new BadRequestException('Recovery requires switching to Pi.');
    if (patch.harness) {
      if (Object.keys(patch).some((key) => key !== 'harness' && key !== 'recoverMissingPi'))
        throw new BadRequestException('Change the engine separately.');
      return this.changeEngine(row, patch.harness, patch.recoverMissingPi);
    }
    // Archiving can take the thread's worktree with it; a worktree with uncommitted changes is not removed unasked (409 before anything changes).
    if (patch.archived === true && patch.worktree === 'remove' && row.worktreePath)
      await this.worktrees.remove(row, { force: false });
    if (row.sessionPath && patch.title !== undefined && patch.title !== row.title) {
      const before = sessionMtime(row.sessionPath);
      // pi gets the name too, so `pi --resume` shows it. Without a file yet, it waits in our row.
      const hint = row.leafId && before !== null && before === row.leafMtime ? row.leafId : undefined;
      await this.sessions.setName(id, row.sessionPath, patch.title, hint);
      // Our own write is not an external change: keep the replay log valid across it.
      const after = sessionMtime(row.sessionPath);
      if (hint && after !== null && before !== after) {
        const { leafId } = await this.sessions.treeSource(id, row.sessionPath);
        await this.threads.setLeaf(id, leafId, after);
      }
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

  /** Interrupted claims may need to wait for storage. Never replay a worktree removal after a restart. */
  private async retryDeletion(row: ThreadRow): Promise<void> {
    if (this.checkingRemoval.has(row.id)) return;
    try {
      await this.deleteThread(row.id, 'keep', row.deleting === 'missing');
    } catch (error) {
      this.logger.warn(`Could not finish deleting thread ${row.id}: ${error}`);
    }
  }

  /** Do the fallible checks before excluding agent completion reports. The SQL claim
   * then checks the binding and foreground run again against concurrent admissions. */
  private async deleteThread(id: string, worktree: WorktreeKeep | 'force', missing: boolean): Promise<boolean> {
    if (this.treeEdits.has(id)) throw new ConflictException('This thread is changing its tree.');
    if (this.copying.has(id)) throw new ConflictException('This thread is being copied. Retry deletion shortly.');
    if (this.switching.has(id)) throw new ConflictException('The thread is changing its engine or folder.');
    if (this.agentAdmissions.has(id))
      throw new ConflictException('A background agent is starting. Retry deletion shortly.');
    if (this.checkingRemoval.has(id) || this.deleting.has(id))
      throw new ConflictException('This thread is being deleted.');
    this.checkingRemoval.add(id);
    const deliveries: (() => Promise<void>)[] = [];
    let committed = false;
    try {
      const row = await this.threads.get(id);
      if (!row) throw new NotFoundException(`Thread ${id} not found.`);
      if (row.publishingCopy) throw new ConflictException('This copy is still being published.');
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
      let deferred: { path: string; proof: string } | undefined;
      if (!pending && row.piImportPossible && !row.sessionPath && row.messageCount > 0) {
        // A never-written parked draft has a different name from the first import.
        const candidate = importPath((await this.sessions.createSession(row.sessionCwd, id)).path, id);
        if (candidate !== file && !(await sessionFileGone(candidate))) {
          const proof = legacyImportProof(row, engineTurns(await this.transcript(id)));
          pending = legacyImport(id, candidate, proof);
          if (!pending) deferred = { path: candidate, proof: JSON.stringify(proof) };
        }
      }
      if (pending) verifyPendingImport(pending);
      const removeWorktree = !!row.worktreePath && worktree !== 'keep';
      const paths = [file, pending?.path].filter((path): path is string => !!path);
      // Replaying a request must never authorize the bytes found on reconnection.
      const files = missing ? [] : row.deleting ? (row.deletionFiles ?? []) : removalFiles(id, paths, removeWorktree);
      if (!missing && row.deleting) {
        const unknown = paths.find((path) => existsSync(path) && !files.some((f) => f.path === path));
        if (unknown) {
          await this.threads.cancelDeletion(id);
          throw new SessionChanged(unknown);
        }
      }
      if (this.agentAdmissions.has(id))
        throw new ConflictException('A background agent is finishing. Retry deletion shortly.');
      this.deferredDeliveries.set(id, deliveries);
      const claim = this.threads.beginDeletion(row, missing ? 'missing' : 'delete', files);
      this.deleting.set(id, claim);
      if (!(await claim)) throw new ConflictException('The thread changed or a run started. Retry deletion shortly.');

      try {
        // Keep history intact until both the session and worktree steps succeed.
        for (const listener of this.deletingListeners) await listener(id);
        this.sessions.dispose(id);
        await this.protection.release(`thread:${id}`);
        if (missing) {
          // A sync client or CLI may have replaced the file while a child was stopping.
          if (!row.sessionPath || !(await sessionFileGone(row.sessionPath))) {
            await this.threads.cancelDeletion(id);
            return false;
          }
        } else {
          await removeSessions(files, (path) => this.sessions.trashSession(path));
          if (removeWorktree) await this.worktrees.remove(row, { force: worktree === 'force' });
        }
      } catch (error) {
        restoreSessions(files);
        await this.threads.cancelDeletion(id);
        throw error;
      }

      if (this.reconciling) this.removedDuringScan.add(id);
      // The transaction transfers responsibility from the parent to a durable cleanup record.
      await this.threads.delete(id, deferred);
      committed = true;
      this.status.gone(id);
      this.status.listChanged();
      // The parent is gone. Deferred cleanup reserves its ID without reporting a refused delete.
      await this.finishCleanup(id, row.harness.kind);
      this.logger.log(`Deleted thread ${id}`);
      return true;
    } finally {
      this.checkingRemoval.delete(id);
      this.deleting.delete(id);
      this.deferredDeliveries.delete(id);
      if (!committed && deliveries.length) {
        const results = await Promise.allSettled(deliveries.map((work) => this.withAgentAdmission(id, work)));
        for (const result of results)
          if (result.status === 'rejected')
            this.logger.warn(`Deferred agent delivery for ${id} failed: ${result.reason}`);
      }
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
        this.threads
          .cleanupFiles(id)
          .then((files) => retireSessions(files, (path) => this.sessions.trashSession(path))),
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
    const row = await this.require(id);
    const cwd = options.cwd ?? row.cwd;
    this.requireDirectory(cwd);
    const from = row.sessionPath;
    if (!from || !existsSync(from)) throw new ConflictException('This thread has no messages to fork yet.');
    return await this.copyFrom({ id, sessionPath: from }, () => this.sessions.forkSession(from, cwd, { stage: true }));
  }

  async clone(id: string, entryId?: string): Promise<ThreadDetail> {
    const row = await this.require(id);
    const from = row.sessionPath;
    if (!from || !existsSync(from)) throw new ConflictException('This thread has no messages to clone yet.');
    return await this.copyFrom({ id, sessionPath: from }, async () => {
      try {
        return await this.sessions.cloneSession(from, entryId, { stage: true });
      } catch (error) {
        if (error instanceof Error && /^The session has no (entries|messages)/.test(error.message))
          throw new ConflictException(error.message);
        if (error instanceof Error && /not found/i.test(error.message)) throw new NotFoundException(error.message);
        throw error;
      }
    });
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
    const source = await this.threads.getBySessionPath(path);
    return await this.copyFrom({ id: source?.id, sessionPath: path }, async () => {
      try {
        return await this.sessions.forkSession(path, cwd, { stage: true });
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        throw new BadRequestException(
          `That file is not a pi session: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
  }

  /**
   * Copies `source` with `make` and adopts the copy. A thread is held from before its cards and settings are read until
   * its copy is a thread, so deleting it or changing its engine meanwhile cannot leave the copy without them.
   */
  private async copyFrom(
    source: { id?: string; sessionPath: string },
    make: () => Promise<NewPiSession>,
  ): Promise<ThreadDetail> {
    const { id } = source;
    if (id) {
      if (this.checkingRemoval.has(id) || this.deleting.has(id))
        throw new ConflictException('This thread is being deleted.');
      if (this.switching.has(id)) throw new ConflictException('The thread is changing its engine or folder.');
      this.holdCopy(id);
    }
    try {
      const row = id ? await this.threads.get(id) : undefined;
      if (id && (!row || row.deleting || row.sessionPath !== source.sessionPath))
        throw new ConflictException('The thread changed while it was being copied. Try again.');
      const snapshot = await this.copySource(source);
      return await this.adoptCopy(await make(), snapshot);
    } finally {
      if (id) this.releaseCopy(id);
    }
  }

  /** The source's display rows and entries, read before the copy is made. */
  private async copySource(source: Pick<ThreadRow, 'sessionPath'> & { id?: string }): Promise<CopySource> {
    const sessionPath = source.sessionPath ?? undefined;
    const id = source.id ?? (sessionPath ? (await this.threads.getBySessionPath(sessionPath))?.id : undefined);
    // Tool cards an engine switch imported live beside pi's text, in our database: the copy gets those of the entries it holds.
    const display = id ? await this.threads.engineDisplay(id) : new Map<string, Message[]>();
    const entries = display.size && sessionPath ? (await readTree(sessionPath)).entries : [];
    return { id, sessionPath, display, entries };
  }

  /** `POST /api/workspaces`: a folder the user opened becomes a known workspace. */
  async addWorkspace(cwd: string): Promise<void> {
    this.requireDirectory(cwd);
    await this.meta.touchWorkspace(cwd);
    this.status.listChanged();
  }

  /** A session file pi wrote becomes a thread; `source` is the thread or file it was copied from. */
  async adopt(session: NewPiSession, source?: Pick<ThreadRow, 'sessionPath'> & { id?: string }): Promise<ThreadDetail> {
    return await this.adoptCopy(session, source && (await this.copySource(source)));
  }

  /**
   * A staged copy is claimed with its cards and its publication journaled in one transaction, then published: no scan or
   * client sees it before it is a whole thread, and a failure before publication leaves nothing outside the staging
   * folder. A file pi already published (an import, a transfer) is claimed even if a scan indexed it first, and is never
   * removed here.
   */
  private async adoptCopy(session: NewPiSession, source?: CopySource): Promise<ThreadDetail> {
    const { staged } = session;
    let proof: SessionProof | undefined;
    if (staged) this.holdCopy(session.id);
    try {
      try {
        // Checked before the protection is copied, so a thread of another file under the ID keeps its own.
        const indexed = await this.threads.get(session.id);
        if (indexed && (staged || indexed.sessionPath !== session.path))
          throw new ConflictException('The session ID already belongs to another file.');
        if (indexed?.deleting) throw new ConflictException('The copy was deleted while it was being made.');
        if (source?.id) await this.protection.copy(source.id, session.id);
        const copied = source?.display.size
          ? copiedDisplay(source.display, source.entries, (await readTree(staged ?? session.path)).entries)
          : new Map<string, Message[]>();
        proof = staged ? sessionProof(staged, session.id) : undefined;
        const claimed = await this.threads.claimCopy(
          {
            id: session.id,
            sessionPath: session.path,
            cwd: session.cwd,
            parentSessionPath: source?.sessionPath,
            staged,
            proof,
          },
          copied,
        );
        if (!claimed) throw new ConflictException('The session ID already belongs to another thread.');
      } catch (error) {
        if (!staged) throw error;
        try {
          await this.discardCopy({ id: session.id, staged });
        } catch (discard) {
          await this.threads.deferCopyDiscard(session.id, staged);
          this.logger.warn(`Will retry removing unpublished copy ${staged}: ${ThreadsService.messageOf(discard)}`);
        }
        throw ThreadsService.notKept(error);
      }
      if (staged && proof) await this.publishCopy({ id: session.id, staged, path: session.path, proof });
    } finally {
      if (staged) this.releaseCopy(session.id);
    }
    const baseCommit = await this.outcomes.headOf(session.cwd);
    await this.threads.setBase(session.id, baseCommit, baseCommit ? 'start' : 'none');
    await this.meta.touchWorkspace(session.cwd);
    // pi has written the file already; pick up its counts, name and preview.
    await this.reconcile();
    return await this.detail((await this.threads.get(session.id)) as ThreadRow);
  }

  /** Nothing reached `path` if publication fails, so the claim is undone; an undo that fails stays journaled for a retry. */
  private async publishCopy(copy: { id: string; staged: string; path: string; proof: SessionProof }): Promise<void> {
    try {
      publishStaged(copy.staged, copy.path, copy.proof);
    } catch (error) {
      try {
        await this.threads.delete(copy.id);
        await this.discardCopy(copy);
        await this.threads.finishCopy(copy.id);
      } catch (undo) {
        this.logger.warn(`Unpublished copy ${copy.id} stays journaled for a retry: ${ThreadsService.messageOf(undo)}`);
      }
      throw ThreadsService.notKept(error);
    }
    await this.threads.markPublished(copy.id);
    await this.cleanupCopy(copy);
  }

  private async cleanupCopy(copy: PendingCopy): Promise<void> {
    try {
      if (copy.proof && existsSync(copy.staged)) verifySession(copy.staged, copy.proof, true);
      await this.discardCopy(copy);
      await this.threads.finishCopy(copy.id);
    } catch (error) {
      this.logger.warn(`Will retry removing staging file ${copy.staged}: ${ThreadsService.messageOf(error)}`);
    }
  }

  /**
   * Finishes copies that were claimed but not published (the backend stopped in between, or undoing a failed
   * publication failed) and discards those whose thread is gone. Returns the IDs still unpublished: their file is
   * missing because it was never published, not because it was deleted.
   */
  async retryCopies(): Promise<Set<string>> {
    const pending = new Set<string>();
    for (const copy of await this.threads.pendingCopies()) {
      if (this.copying.has(copy.id) || this.checkingRemoval.has(copy.id) || this.deleting.has(copy.id)) {
        if (copy.path) pending.add(copy.id);
        continue;
      }
      this.holdCopy(copy.id);
      try {
        const row = await this.threads.get(copy.id);
        if (copy.path && row?.deleting) {
          pending.add(copy.id);
          continue;
        }
        if (copy.path && row && row.sessionPath === copy.path) {
          // Old journals have no proof. Only the original staging name can supply one.
          const proof = copy.proof ?? sessionProof(copy.staged, copy.id);
          publishStaged(copy.staged, copy.path, proof);
          await this.threads.markPublished(copy.id);
        }
        await this.cleanupCopy(copy);
      } catch (error) {
        if (copy.path) pending.add(copy.id);
        this.logger.warn(`Copy ${copy.id} is not published yet: ${ThreadsService.messageOf(error)}`);
      } finally {
        this.releaseCopy(copy.id);
      }
    }
    return pending;
  }

  /** Removes the staged name of a copy, and its protection unless a thread holds the ID. No scan listed the staged file. */
  private async discardCopy(copy: { id: string; staged: string }): Promise<void> {
    if (!(await this.threads.get(copy.id))) await this.protection.forgetThread(copy.id);
    discardStaged(copy.staged);
  }

  private holdCopy(id: string): void {
    this.copying.set(id, (this.copying.get(id) ?? 0) + 1);
  }

  private releaseCopy(id: string): void {
    const holds = (this.copying.get(id) ?? 1) - 1;
    if (holds > 0) this.copying.set(id, holds);
    else this.copying.delete(id);
  }

  private static notKept(error: unknown): Error {
    if (error instanceof HttpException) return error;
    return new ConflictException(`The copy was not kept: ${ThreadsService.messageOf(error)}. Try again.`);
  }

  private static messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  async setCompactionPercent(id: string, percent: number | null): Promise<void> {
    await this.openSession(id);
    if (!(await this.threads.setCompactionPercent(id, percent)))
      throw new ConflictException('This thread no longer uses pi.');
    await this.sessions.setCompactionPercent(id, percent);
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
    if (this.switching.has(id)) throw new ConflictException('The thread is changing its engine or folder.');
    let pending = this.openingSessions.get(id);
    if (!pending) {
      pending = (async () => {
        const target = await this.prepareRun(id, row.cwd, { open: true });
        const info = await this.sessions.open(id, target);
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
    if (!row.sessionPath) throw new ConflictException('Only Pi threads have native session tree entries.');
    const valid = row.leafId !== null && row.leafMtime !== null && sessionMtime(row.sessionPath) === row.leafMtime;
    const source = await this.sessions.treeSource(id, row.sessionPath, valid ? (row.leafId ?? undefined) : undefined);
    const tree = buildSessionTree(source.entries, source.leafId);
    await this.threads.setForkCount(id, tree.forks, sessionMtime(row.sessionPath));
    return source;
  }

  async prepareLocalRun(
    id: string,
    kind: Exclude<ThreadHarness['kind'], 'pi'>,
    optionsOnly = false,
  ): Promise<ThreadRow> {
    const row = await this.require(id);
    if (row.harness.kind !== kind || this.deleting.has(id) || this.switching.has(id))
      throw new ConflictException('Unavailable local agent thread.');
    await this.protection.assertHostCapability(id, 'External agents');
    const cwd = row.worktreePath ?? row.cwd;
    if (cwd !== row.sessionCwd) throw new ConflictException('The original agent folder is unavailable.');
    this.requireDirectory(cwd);
    if (optionsOnly) return row;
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
    if (this.switching.has(threadId)) throw new ConflictException('The thread is changing its engine or folder.');
    if (this.deleting.has(threadId)) throw new ConflictException('This thread is being deleted.');
    let row = await this.threads.get(threadId);
    if (row?.publishingCopy) throw new ConflictException('This copy is still being published.');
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
      if (await this.threads.cleanupPending(threadId)) throw new ConflictException('This thread is being deleted.');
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
    const requireFile = hasPersistedSession(row);
    if (requireFile && !(await sessionFilePresent(row.sessionPath))) throw unavailableSession();
    const cwd = await this.workFolder(row);
    void this.outcomes.track(cwd);
    // pi persists a leaf only by appending an entry; the one the app moved to counts while the file is as we left it.
    const leafValid = row.leafId !== null && row.leafMtime !== null && sessionMtime(row.sessionPath) === row.leafMtime;
    return {
      cwd,
      requireFile,
      sessionPath: row.sessionPath,
      title: row.title ?? undefined,
      compactionPercent: row.compactionPercent,
      leafId: leafValid ? (row.leafId ?? undefined) : undefined,
      forceCwd: cwd !== row.sessionCwd,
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
      if (hasPersistedSession(row)) throw new ConflictException('The Pi session file changed. Reopen the thread.');
      // The first prompt and the picker can share one Pi open and both try to record its file.
      if (!(await this.threads.bindDraft(threadId, row.sessionPath, info.sessionFile))) {
        const current = await this.require(threadId);
        if (current.sessionPath !== info.sessionFile || current.engineRevision !== row.engineRevision)
          throw new ConflictException('The Pi session file changed. Reopen the thread.');
      }
    }
  }

  // ---- reconcile

  /** A deleted legacy import may have been offline. Only the exact native messages
   * and the original import markers count as our file. Leave later CLI edits alone. */
  private async removeDeferredImport(id: string, path: string): Promise<boolean> {
    if (importPath(path, id) !== path) return false;
    const saved = await this.threads.importProof(id, path);
    if (!saved) return false;
    let pending;
    try {
      pending = legacyImport(id, path, JSON.parse(saved));
    } catch (error) {
      // An edited file belongs to the CLI. Keep retrying unavailable storage.
      if (!(error instanceof UnverifiedImport)) throw error;
      this.logger.warn(error.message);
      return false;
    }
    if (!pending || !verifyPendingImport(pending)) return true;
    if (this.sessions.trashSession(path) === 'missing') throw unavailableSession();
    await this.threads.forgetImportProof(id, path);
    return true;
  }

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
    const unpublished = await this.retryCopies();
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
    const ownerOf = new Map<string, string>();
    for (const row of await this.threads.all()) {
      if (row.sessionPath) ownerOf.set(row.sessionPath, row.id);
      if (row.sessionCwd !== row.cwd) projectOfFolder.set(row.sessionCwd, row.cwd);
      if (row.worktreePath) projectOfFolder.set(row.worktreePath, row.cwd);
    }
    for (const info of infos) {
      seen.add(info.id);
      const owner = ownerOf.get(info.path);
      // A file replaced by a different session cannot be bound to both IDs.
      // Defer this file alone so unrelated sessions and deletion recovery still run.
      if (owner && owner !== info.id) {
        if (changed.has(info))
          this.logger.warn(`Session ${info.path} now belongs to a different thread. Keeping both identities separate.`);
        this.deferredIndex.add(info.id);
        continue;
      }
      if (
        unpublished.has(info.id) ||
        cleanupPending.has(info.id) ||
        this.deleting.has(info.id) ||
        this.removedDuringScan.has(info.id)
      ) {
        if (changed.has(info)) this.deferredIndex.add(info.id);
        continue;
      }
      const project = projectOfFolder.get(info.cwd) ?? info.cwd;
      lastOpened.set(project, Math.max(lastOpened.get(project) ?? 0, info.modified));
      if (!changed.has(info) && !this.deferredIndex.has(info.id)) continue;
      if (this.deferredIndex.has(info.id) && !existsSync(info.path)) continue;
      this.deferredIndex.delete(info.id);
      try {
        if (await this.removeDeferredImport(info.id, info.path)) continue;
      } catch (error) {
        this.deferredIndex.add(info.id);
        this.logger.warn(`Deferred import cleanup for ${info.id} failed: ${error}`);
        continue;
      }
      if (this.deleting.has(info.id) || this.removedDuringScan.has(info.id)) continue;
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
    for (const id of this.deferredIndex) if (!seen.has(id)) this.deferredIndex.delete(id);
    for (const [cwd, at] of lastOpened) await this.meta.touchWorkspace(cwd, at, { passive: true });

    // A session file that vanished (deleted with the CLI, say) takes its thread with it. A thread
    // that never had a file is a draft and stays.
    let removed = 0;
    for (const row of await this.threads.all()) {
      if (unpublished.has(row.id) || this.copying.has(row.id)) continue;
      if (row.deleting) {
        await this.retryDeletion(row);
        continue;
      }
      if (!row.sessionPath || seen.has(row.id) || !hasPersistedSession(row)) continue;
      if (
        this.checkingRemoval.has(row.id) ||
        this.deleting.has(row.id) ||
        this.switching.has(row.id) ||
        this.agentAdmissions.has(row.id)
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
      ...(row.harness.kind === 'pi' ? {} : this.status.harnessState(row)),
      ...(row.harness.kind === 'acp' &&
      (await CloudAcpSession.enabled(this.config.dataDir, row.id, row.cwd, row.harness.agentId))
        ? { cloudAcp: true as const }
        : {}),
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
    if (row.publishingCopy) throw new ConflictException('This copy is still being published.');
    if (row.deleting) throw new ConflictException('This thread is being deleted.');
    return row;
  }

  requireDirectory(cwd: string): void {
    if (!isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
      throw new BadRequestException(`${cwd} is not an existing absolute folder.`);
    }
  }
}
