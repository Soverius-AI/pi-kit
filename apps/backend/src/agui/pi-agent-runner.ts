import { checkRevision, nativeRevision, type SavedHistory } from '../threads/saved-history';
import { branchRequest, branchCommit, branchSnapshot, type BranchRequest } from './branch';
import { nativeMessages, withDisplay } from '../threads/branched-history';
import { ThreadsService } from '../threads/threads.service';
import { ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { type AbstractAgent, type BaseEvent, EventType, type RunAgentInput, type RunStartedEvent } from '@ag-ui/client';
import {
  AgentRunner,
  type AgentRunnerConnectRequest,
  type AgentRunnerIsRunningRequest,
  type AgentRunnerRunRequest,
  type AgentRunnerStopRequest,
} from '@copilotkit/runtime/v2';
import {
  type ComposerRegistration,
  isProxiedMcpRun,
  parseAgentQuestionId,
  reviewBatchOf,
  REPLAY_CURSOR_HEADER,
  REPLAY_CURSOR_METADATA,
  REPLAY_RESET_EVENT,
  THREAD_HYDRATION_HEADER,
  THREAD_HYDRATION_EVENT,
} from '@pi-kit/protocol';
import {
  closeRun,
  createMapContext,
  isAborted,
  isInterrupt,
  isTerminal,
  buildSessionTree,
  mapEvent,
  mapUiEvent,
  messagesSnapshot,
  replayEvent,
  type PiUiEvent,
  sessionToMessages,
  subagentRunIdOf,
} from '@pi-kit/pi-adapter';
import { defer, Observable, of, ReplaySubject, Subject, type Subscription, switchMap } from 'rxjs';
import { randomUUID } from 'node:crypto';
import { EventLogRepository } from '../db/event-log.repository';
import { ChangesRepository } from '../db/changes.repository';
import { type ThreadRow, ThreadsRepository } from '../db/threads.repository';
import { PiSessionService } from '../pi/pi-session.service';
import { RunSnapshotsService } from '../snapshots/run-snapshots.service';
import { transcriptFacts } from '../threads/transcript';
import { sessionMtime } from '../threads/session-files';
import { lastAssistantLine } from '../threads/thread-context';
import {
  EngineRegistry,
  type EngineContext,
  type EngineProvider,
  type EngineRun,
  type EngineTurn,
} from './engines/engine-registry';
import { newestUserMessage, streamingBehavior, withPendingInput, withReceipt } from './run-input';
import { composerChanges, foldComposer } from './composer-log';
import { InterruptCloser } from './interrupt-closer';
import { COMPACTION, LogCompactor } from './log-compactor';
import { runWithMiddleware } from './run-with-middleware';
import { subagentEnvelope } from './pi-agent';
import { hydrateThread } from './thread-hydration';

const logger = new Logger('PiAgentRunner');

/** How long registrations wait for others before they are written. */
const COMPOSER_BATCH_MS = 20;
/** How often a queued message looks whether pi took the prompt of the run before it. */
const PROMPT_LOOK_MS = 20;

const RESTART_MESSAGE = 'The app was closed while this run was in progress.';

type PromptRun = {
  request: AgentRunnerRunRequest;
  selected?: ThreadRow;
  provider: EngineProvider;
} & ({ engine: EngineRun } | { plan: BranchRequest; prepare: (branch: EngineContext['branch']) => EngineRun });

interface PendingBranch {
  selected: ThreadRow;
  replacement: ReturnType<SavedHistory['branch']>;
  publication: ReturnType<typeof branchCommit>;
}

interface ActiveRun {
  runId: string;
  history: EngineProvider['historySource'];
  stop(): Promise<void> | undefined;
  /** This run's events so far, to close it properly if its stream ends badly. */
  events: BaseEvent[];
  /** Live feed for `connect()` followers; a storage failure has no durable log position. */
  live: Subject<{ seq?: number; event: BaseEvent }>;
  upstream?: Subscription;
  /** Writes an event into this run's log and feeds it to the followers and the run's own stream. */
  emit?: (event: BaseEvent) => void;
  close?: () => void;
  drain?: Promise<void>;
  shutdown?: () => void;
  /** Aborts preflight as well as an already running prompt. */
  controller: AbortController;
}

/**
 * Durable threads for CopilotKit's runtime. It replaces `InMemoryAgentRunner`:
 *
 * - `run()` takes the thread's lock (an in-process map entry and a `runs` row), starts the `PiAgent`
 *   and appends every event to `thread_events` as it passes. The run belongs to the runner, not to the
 *   HTTP request: a client that disconnects or reloads does not stop it, `stop()` does.
 * - `connect()` replays the stored log and then follows the active run, if any.
 * - When a run ends, the log gets a `MESSAGES_SNAPSHOT` built from pi's session file and is compacted.
 *
 * pi's session file stays the source of truth. If it changed without us (the CLI continued the
 * session) `connect()` throws the log away and synthesises it from the file.
 */
export interface ReplayProjection {
  readonly header: string;
  hydration(value: ReturnType<typeof hydrateThread>): Record<string, unknown>;
  event(event: BaseEvent): BaseEvent;
}

@Injectable()
export class PiAgentRunner extends AgentRunner implements OnModuleInit, OnModuleDestroy {
  private readonly active = new Map<string, ActiveRun>();
  /** Threads where pi started a turn while a run was still going (or still ending): followed once that run is over. */
  private readonly pendingTurns = new Set<string>();
  private readonly projections: ReplayProjection[] = [];
  private readonly listeners: (() => void)[] = [];
  private destroyed = false;
  private readonly maintenance = new Set<Promise<void>>();
  private readonly threadGates = new Map<string, Promise<unknown>>();
  /** Toolbar registrations that came while no run listened, waiting a moment so ones that arrive together are written together. */
  private readonly pendingComposer = new Map<
    string,
    { timer: NodeJS.Timeout; registrations: ComposerRegistration[] }
  >();
  private readonly compactor: LogCompactor;
  private readonly interrupts: InterruptCloser;
  /** The agent a run of a turn pi started by itself attaches with (`AguiService` hands over the registered `PiAgent`). */
  private followAgent?: () => AbstractAgent;
  /** The runner of the agent `pi-bg`, whose requests the runtime sends here like every other agent's. */
  private background?: Pick<PiAgentRunner, 'run' | 'connect' | 'stop'> & {
    isRunning(threadId: string): boolean;
    owns(threadId: string): Promise<boolean>;
  };

  constructor(
    private readonly log: EventLogRepository,
    private readonly threads: ThreadsRepository,
    private readonly sessions: PiSessionService,
    private readonly engines: EngineRegistry,
    /** The snapshot of the folder is taken before pi gets the prompt (`beforePrompt`); absent in tests that do not care. */
    @Optional() private readonly snapshots?: RunSnapshotsService,
    @Optional() private readonly service?: ThreadsService,
    @Optional() private readonly changes?: ChangesRepository,
  ) {
    super();
    this.compactor = new LogCompactor(log);
    this.interrupts = new InterruptCloser(log);
    service?.useEngineGate(
      (id, work) =>
        this.withThreadGate(id, async () => {
          if (this.hasLivePrompt(id) || this.engines.hasBackgroundWork(id))
            throw new ConflictException('Finish the current run or approval before changing the engine or folder.');
          await this.reconcileCurrent(id);
          await work();
          this.engines.release(id);
        }),
      (id) => this.active.has(id),
    );
  }

  /**
   * Runs still marked 'running' belong to a process that is gone: close them in the log as aborted. Navigating the
   * session tree outside a run (the panel, an extension) is written to the log as a small run of its own.
   */
  async onModuleInit(): Promise<void> {
    this.listeners.push(
      this.sessions.onTreeChanged((threadId) =>
        this.publishBranch(threadId).catch((error) => logger.error(String(error))),
      ),
      this.sessions.onUnattachedUiEvent((threadId, event) => this.publishUiEvent(threadId, event)),
      this.sessions.onTurnStarted((threadId) => this.followTurn(threadId)),
      this.engines.onTurn((turn) => this.followEngineTurn(turn)),
    );
    for (const { threadId, runId } of await this.log.staleRuns()) {
      const history = await this.log.read(threadId);
      const events = history.filter((stored) => stored.runId === runId).map((stored) => stored.event);
      const closing = closeRun(events, { message: RESTART_MESSAGE, code: 'aborted' });
      const row = await this.threads.get(threadId);
      const mtime = sessionMtime(row?.sessionPath ?? null);
      if (row?.sessionPath && mtime !== null && !events.some(isTerminal)) {
        try {
          const notes = await this.missingAgentNotes(
            threadId,
            runId,
            row.sessionPath,
            history.map(({ event }) => event),
          );
          // Close incomplete blocks before the notes, keeping the aborted run's terminal last.
          closing.splice(-1, 0, ...notes);
        } catch (error) {
          logger.warn(`Could not recover agent messages for ${threadId}: ${String(error)}`);
        }
      }
      if (closing.length) await this.log.appendMany(threadId, runId, closing);
      await this.log.endRun(runId, 'aborted');
      if (row?.sessionPath) await this.threads.setLogMtime(threadId, mtime);
      logger.warn(`Marked run ${runId} of thread ${threadId} as aborted (the backend restarted mid-run).`);
    }
  }

  /** Pi can persist a report before the runner subscribes to the turn it started. A crash skips
   * the final snapshot that normally fills this gap. Restore only missing delivery references,
   * preserving streamed events and the run's abort marker without prompting the parent again. */
  private async missingAgentNotes(threadId: string, runId: string, path: string, history: BaseEvent[]) {
    const session = await this.sessions.readSession(path);
    if (session.id !== threadId) return [];
    const seen = new Set(hydrateThread(history).messages.map((message) => message.subagentRunId));
    const notes: BaseEvent[] = [];
    for (const entry of session.entries) {
      if (entry.type !== 'custom_message' || entry['display'] !== true) continue;
      const ref = subagentRunIdOf(entry['customType'] as string | undefined, entry['details']);
      if (!ref || seen.has(ref)) continue;
      const event = { type: 'message_end', message: { ...entry, role: 'custom' } };
      const ctx = createMapContext({ threadId, runId, newId: () => entry.id });
      notes.push(...subagentEnvelope(event, mapEvent(event, ctx)));
      seen.add(ref);
    }
    return notes;
  }

  /** Stop event producers and delayed toolbar writes before the database's application shutdown hook closes it. */
  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    this.listeners.splice(0).forEach((leave) => leave());
    for (const queued of this.pendingComposer.values()) clearTimeout(queued.timer);
    this.pendingComposer.clear();
    const runs = [...this.active.entries()];

    if (runs.length)
      logger.warn(
        `RUN_SHUTDOWN ${JSON.stringify({ pid: process.pid, runs: runs.map(([threadId, { runId }]) => ({ threadId, runId })) })}`,
      );
    for (const [, run] of runs) run.shutdown?.();
    await this.engines.close();
    for (const [, run] of runs) {
      await run.drain;
      // Initialization may have installed a later event queue while we awaited it.
      await run.drain;
    }
    await Promise.allSettled([...this.maintenance]);
    await Promise.allSettled([...this.threadGates.values()]);
  }

  useReplayProjection(projection: ReplayProjection): void {
    this.projections.push(projection);
  }

  useAgent(factory: () => AbstractAgent): void {
    this.followAgent = factory;
  }

  useBackground(runner: NonNullable<PiAgentRunner['background']>): void {
    this.background = runner;
  }

  /** A request of `pi-bg`: by its agent id where the runtime says it, else by the thread id, which is then an agent's. */
  private async isBackground(request: { threadId: string; agent?: AbstractAgent; agentId?: string }): Promise<boolean> {
    return (
      !!this.background &&
      (request.agent?.agentId === 'pi-bg' ||
        request.agentId === 'pi-bg' ||
        (await this.background.owns(request.threadId)))
    );
  }

  /**
   * pi started a turn nobody prompted (an extension's `pi.sendMessage(…, { triggerTurn: true })` or `pi.sendUserMessage()` in an idle thread):
   * it gets a run of its own, with the lock and the log of any other, so an open transcript follows it (the status channel
   * says the thread runs, and the renderer connects again) and a later `connect()` replays it. While a run of the thread is going the turn
   * waits: the current run may already include it in its final snapshot. Otherwise it gets a run of its own (`followPending`).
   */
  private followTurn(threadId: string): void {
    if (this.destroyed || !this.followAgent) return;
    if (this.active.has(threadId)) {
      this.pendingTurns.add(threadId);
      return;
    }
    const runId = `turn-${randomUUID()}`;
    const input: RunAgentInput = {
      threadId,
      runId,
      state: {},
      messages: [],
      tools: [],
      context: [],
      forwardedProps: { followTurn: true },
    };
    try {
      this.run({ threadId, agent: this.followAgent(), input }).subscribe({
        error: () => {
          // A foreground request can win the lock while we look up the thread's engine.
          if (this.active.has(threadId)) this.pendingTurns.add(threadId);
        },
      });
    } catch (error) {
      logger.warn(
        `Could not follow the turn pi started in ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * A fast turn can start and settle while the previous snapshot is being committed. Follow it even if pi is now idle
   * so the next snapshot reaches both live clients and replay. Following never sends another prompt.
   */
  private followPending(threadId: string): void {
    if (!this.pendingTurns.delete(threadId)) return;
    queueMicrotask(() => {
      if (this.active.has(threadId) || !this.sessions.has(threadId)) return;
      if (this.sessions.pendingDialogs(threadId).length > 0) return;
      this.followTurn(threadId);
    });
  }

  run(request: AgentRunnerRunRequest): Observable<BaseEvent> {
    if (this.destroyed) throw new Error('The backend is shutting down.');
    const captured = this.engines.captureSessions(request.threadId);
    const foreground = () => {
      if (request.threadId !== request.input.threadId) throw new Error('Thread owner mismatch.');
      return defer(() => this.threads.get(request.threadId)).pipe(
        switchMap((row) => this.runForeground(request, captured, row)),
      );
    };
    const backgroundRunner = this.background;
    if (!backgroundRunner) return foreground();
    return defer(() => this.isBackground(request)).pipe(
      switchMap((background) => (background ? backgroundRunner.run(request) : foreground())),
    );
  }

  private followEngineTurn(turn: EngineTurn): void {
    if (this.destroyed || !turn.current()) return;
    const active = this.active.get(turn.threadId);
    if (active) {
      // The provider may already be on its next turn while the last snapshot is being committed.
      active.live.subscribe({ complete: () => this.followEngineTurn(turn) });
      return;
    }
    this.recordRun(turn).subscribe({
      error: (error) => logger.warn(`Could not record agent turn in ${turn.threadId}: ${String(error)}`),
    });
  }

  private runForeground(
    original: AgentRunnerRunRequest,
    captured: ReturnType<EngineRegistry['captureSessions']>,
    selected?: ThreadRow,
  ): Observable<BaseEvent> {
    if (this.destroyed) throw new Error('The backend is shutting down.');
    const { threadId, agent } = original;
    const provider = this.engines.resolve(selected?.harness);
    const input = { ...original.input };
    const user = newestUserMessage(input.messages);
    if (user && provider.historySource === 'events' && !input.resume?.length) {
      // Preserve creation order across native imports and path switches.
      input.messages = [
        ...input.messages.slice(0, -1),
        { ...user, metadata: { ...user.metadata, piKitTurnAt: new Date().toISOString() } },
      ];
    }
    const request = { ...original, input };
    const start = captured.get(provider) ?? provider.prepare.bind(provider);
    const prepare = (branch?: EngineContext['branch']) =>
      start({ input, agent, branch, beforePrompt: (id) => this.beforePrompt(id) });
    const plan = branchRequest(input);
    if (plan) return this.recordRun({ request, provider, selected, plan, prepare });

    // Validate provider support before allowing any route to bypass the run lock.
    const engine = prepare();
    // Steering and follow-ups go to the run that is going; they are neither a run of their own
    // nor part of the log (the message appears when pi delivers it, through that run's stream).
    if (
      streamingBehavior(input) &&
      (this.active.has(threadId) || (this.sessions.has(threadId) && this.sessions.isStreaming(threadId)))
    ) {
      // The run going on may not have handed pi its prompt yet (it waits for the folder's snapshot, then prepares the session): this message
      // would reach an idle pi first and start as a prompt of its own. It waits until pi works on that prompt, or the run is over; a run that
      // was stopped meanwhile takes its queued messages with it. Otherwise the message is routed again: queued while pi works, else (the run
      // ended without pi working: its prompt failed) a run of its own, with the lock, the log and the snapshots.
      const active = this.active.get(threadId);
      if (!active || this.piWorks(threadId)) return runWithMiddleware(agent, input);
      return defer(() => this.untilPiTakesPrompt(threadId, active)).pipe(
        switchMap(() => (active.controller.signal.aborted ? stoppedRun(threadId, input.runId) : this.run(request))),
      );
    }
    // An MCP App asking for its resource or calling a tool is a relay, not a run: it takes no lock (the
    // widget waits for the agent to be idle anyway), writes nothing to the log (resources are whole HTML pages) and
    // never touches pi's session. Its answer is the `RUN_FINISHED.result` of the stream it gets back.
    if (isProxiedMcpRun(input.forwardedProps)) return runWithMiddleware(agent, input);
    // The user's answer to a background agent's question is a relay too: the agents settle it, nothing of pi's changes.
    if (
      provider.historySource === 'pi-session' &&
      input.resume?.length &&
      input.resume.every((entry) => parseAgentQuestionId((entry as { interruptId?: string }).interruptId))
    )
      return runWithMiddleware(agent, input);
    return this.recordRun({ request, provider, selected, engine });
  }

  /** Resolve under the thread gate. Only a declined native plan may take the portable path. */
  private async resolveBranch(
    threadId: string,
    selected: ThreadRow | undefined,
    plan: BranchRequest,
    provider: EngineProvider,
  ): Promise<{ branch: NonNullable<EngineContext['branch']>; pending?: PendingBranch }> {
    if (
      !selected ||
      !this.service ||
      this.engines.hasLivePrompt(threadId) ||
      this.engines.hasBackgroundWork(threadId) ||
      (await this.threads.hasActiveAgents(threadId))
    )
      throw new ConflictException('Finish the current run or approval before branching.');
    if (provider.historySource === 'pi-session') {
      const native = await this.service.treeSource(threadId);
      // A legacy client sends no revision, so there is nothing to check its branch against.
      if ('intent' in plan) checkRevision(plan.intent.expectedRevision, nativeRevision(selected));
      const { turnId, cut } = 'intent' in plan ? plan.intent : { turnId: plan.legacyTurnId, cut: 'before' as const };
      const entry = native.entries.find((e) => e.id === turnId);
      if (entry?.type !== 'message' || (entry['message'] as { role?: string })?.role !== 'user')
        throw new ConflictException('That turn is no longer available to branch from.');
      const branch = provider.nativeBranch?.({ threadId, turnId, cut });
      if (!branch) throw new ConflictException('The engine cannot branch at that position.');
      return { branch };
    }
    if (!('intent' in plan)) throw new ConflictException('This agent cannot branch from an earlier message.');
    const { intent, user } = plan;
    const history = await this.service.savedHistory(selected);
    const replacement = history.branch(intent, user);
    const native = provider.nativeBranch?.({ threadId, turnId: intent.turnId, cut: intent.cut });
    const publication = branchCommit();
    const { committed } = publication;
    return {
      branch: native ? { ...native, committed } : { kind: 'portable', history: replacement.context(), committed },
      pending: { selected, replacement, publication },
    };
  }

  private recordRun(source: EngineTurn | PromptRun): Observable<BaseEvent> {
    const { threadId, runId } = 'request' in source ? source.request.input : source;
    let pending: PendingBranch | undefined;
    const history = 'request' in source ? source.provider.historySource : 'events';
    let engine = 'engine' in source ? source.engine : undefined;
    if (this.active.has(threadId)) throw new Error('Thread already running');
    if (history === 'pi-session') this.service?.assertTreeIdle(threadId);
    const active: ActiveRun = {
      runId,
      history,
      stop: () => ('events' in source ? source.stop() : engine?.stop()),
      controller: new AbortController(),
      events: [],
      live: new Subject(),
    };
    const { signal } = active.controller;
    this.active.set(threadId, active);
    const out = new ReplaySubject<BaseEvent>(Infinity);
    active.close = () => {
      out.complete();
      active.live.complete();
    };

    const publish = (seq: number, event: BaseEvent): void => {
      active.events.push(event);
      const delivered = this.withCursor(threadId, seq, event);
      active.live.next({ seq, event: delivered });
      out.next(delivered);
    };
    const emit = async (event: BaseEvent): Promise<void> =>
      publish(await this.log.append(threadId, runId, event), event);
    const emitAll = async (events: BaseEvent[]): Promise<void> => {
      const seqs = await this.log.appendMany(threadId, runId, events);
      events.forEach((event, index) => publish(seqs[index], event));
    };
    // Middleware can defer RUN_STARTED while session_start extensions already publish toolbar events.
    // AG-UI requires the run to start before any of those events reach the client or replay log.
    let started = false;
    const beforeStart: BaseEvent[] = [];
    // RxJS reports exceptions thrown by observer callbacks as uncaught exceptions. Never let a write
    // failure escape a next/error/complete callback: only this run should end, even when storage is unavailable.
    let storageFailureHandled = false;
    const storageFailed = async (error: unknown): Promise<void> => {
      if (storageFailureHandled || this.active.get(threadId) !== active) return;
      storageFailureHandled = true;
      pending?.publication.reject(error);
      logger.error(
        `Writing run ${runId} of thread ${threadId} failed: ${error instanceof Error ? error.stack : String(error)}`,
      );
      try {
        await this.log.endRun(runId, 'error');
      } catch (endError) {
        logger.error(`Releasing run ${runId} failed: ${String(endError)}`);
      }
      try {
        active.upstream?.unsubscribe();
      } catch (stopError) {
        logger.warn(`Unsubscribing run ${runId} failed: ${String(stopError)}`);
      }
      // Dispatch cancellation before clients see the error and can start a replacement run.
      try {
        active.controller.abort();
        void active
          .stop()
          ?.catch((abortError: unknown) => logger.warn(`Stopping run ${runId} failed: ${String(abortError)}`));
      } catch (abortError) {
        logger.warn(`Stopping run ${runId} failed: ${String(abortError)}`);
      }
      this.active.delete(threadId);
      for (const event of closeRun(active.events, {
        message: 'The run stopped because its events could not be saved.',
        code: 'EVENT_LOG_ERROR',
      })) {
        // These events have no durable cursor. A reconnect resumes from the last successful write.
        active.live.next({ event });
        out.next(event);
      }
      active.close?.();
    };
    // RxJS producers cannot await next(). Events that arrive while a write is in flight overflow into one batch,
    // written in a single transaction once that write commits, so a fast producer never outruns the log.
    let accepting = true;
    let tail = Promise.resolve();
    let batch: BaseEvent[] | undefined;
    const enqueue = (work: () => Promise<void>): void => {
      if (!accepting) return;
      batch = undefined;
      tail = tail
        .then(async () => {
          if (this.active.get(threadId) === active) await work();
        })
        .catch(async (error) => {
          accepting = false;
          await storageFailed(error);
        });
      active.drain = tail;
    };
    const write = (event: BaseEvent): void => {
      if (!accepting) return;
      if (batch) {
        batch.push(event);
        return;
      }
      const events = [event];
      enqueue(async () => {
        if (batch === events) batch = undefined;
        await emitAll(events);
      });
      batch = events;
    };
    active.emit = (event) => {
      if (!accepting || this.active.get(threadId) !== active) return;
      // Stage synchronously while RUN_STARTED is pending. Enqueueing this behind a terminal
      // already accepted from a burst would otherwise lose session_start registrations.
      if (!started) beforeStart.push(event);
      else write(event);
    };
    const finish = async (terminal: BaseEvent): Promise<void> => {
      if (this.active.get(threadId) !== active) return;
      accepting = false;
      pending?.publication.reject(new Error('The run ended before the branch was accepted.'));
      await this.endRun(threadId, active, terminal, emit);
      if (signal.aborted && active.history === 'events' && isInterrupt(terminal)) {
        await active.stop();
        await this.closeInterrupt(threadId, true, active.runId);
      }
      this.active.delete(threadId);
      active.close?.();
      this.followPending(threadId);
    };
    const fail = async (message: string, code: string): Promise<void> => {
      if (this.active.get(threadId) !== active) return;
      const closing = closeRun(active.events, { message, code });
      const terminal = closing.pop() as BaseEvent;
      for (const event of closing) await emit(event);
      await finish(terminal);
    };
    const acceptBranch = async (pending: PendingBranch, start: RunStartedEvent): Promise<boolean> => {
      const {
        selected,
        replacement: { prefix, user, saved },
        publication,
      } = pending;
      const bare = { type: EventType.RUN_STARTED, threadId, runId } as BaseEvent;
      const input = start.input;
      if (
        start.threadId !== threadId ||
        start.runId !== runId ||
        input?.threadId !== threadId ||
        input.runId !== runId ||
        input.messages.length !== 1 ||
        newestUserMessage(input.messages)?.id !== user.id
      ) {
        await emit(bare);
        await fail('The engine acknowledged a different branch prompt.', 'conflict');
        return false;
      }
      // The engine already has the prompt and holds its output for this write. A Stop that arrives
      // meanwhile cancels that turn, and a rejected write makes the engine discard its new session.
      const batch: BaseEvent[] = [start, branchSnapshot(prefix, user)];
      let seqs: number[];
      try {
        seqs = await this.threads.publishPath(selected, saved, runId, () =>
          this.log.appendMany(threadId, runId, batch),
        );
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        publication.reject(error);
        await emit(bare);
        await fail(error.message, 'conflict');
        return false;
      }
      publication.resolve();
      batch.forEach((item, index) => publish(seqs[index], item));
      return true;
    };
    active.shutdown = () => {
      active.controller.abort();
      active.upstream?.unsubscribe();
      if (active.upstream) enqueue(() => fail(RESTART_MESSAGE, 'aborted'));
      accepting = false;
    };
    const initialize = async (): Promise<void> => {
      try {
        await this.withThreadGate(threadId, async () => {
          if ('current' in source && !source.current()) throw new ConflictException('The engine session changed.');
          const selected = 'request' in source ? source.selected : undefined;
          // A pending switch can finish while this prompt waits for admission, even between two ACP adapters.
          if (selected) {
            const current = await this.threads.get(threadId);
            if (!current || current.engineRevision !== selected.engineRevision)
              throw new ConflictException('The engine changed. Check the selected engine before sending again.');
          }
          if ('plan' in source) {
            const resolved = await this.resolveBranch(threadId, selected, source.plan, source.provider);
            pending = resolved.pending;
            engine = source.prepare(resolved.branch);
          } else if ('request' in source && history === 'events' && !source.request.input.resume?.length) {
            const user = newestUserMessage(source.request.input.messages);
            if (user && (await this.log.hasMessage(threadId, user.id)))
              throw new ConflictException('A new prompt needs a new message id.');
          }
          await this.log.beginRun(threadId, runId);
        });
      } catch (error) {
        pending?.publication.reject(error);
        this.active.delete(threadId);
        out.error(error);
        active.live.complete();
        return;
      }
      if (this.destroyed) {
        await fail(RESTART_MESSAGE, 'aborted');
        return;
      }
      if (signal.aborted) {
        await emit({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
        await finish({ type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } } as BaseEvent);
        return;
      }
      try {
        const upstream =
          'events' in source
            ? source.events
            : runWithMiddleware(source.request.agent, source.request.input, engine?.agent);
        active.upstream = upstream.subscribe({
          next: (event) => {
            if (isTerminal(event)) enqueue(() => finish(event));
            else if (event.type === EventType.RUN_STARTED)
              enqueue(async () => {
                const start = event as RunStartedEvent;
                if (pending && start.input?.messages?.length) {
                  if (!(await acceptBranch(pending, start))) return;
                  pending = undefined;
                } else {
                  // A bare start precedes a preflight failure. No replacement was accepted.
                  // An event engine starts with the prompt once it has dispatched it, so that start is the receipt.
                  // Pi's start only shows the prompt. Pi sends the receipt itself once it holds the message.
                  const dispatched = newestUserMessage(start.input?.messages ?? []);
                  await emit(
                    'request' in source && history === 'pi-session'
                      ? withPendingInput(event, source.request.input)
                      : dispatched
                        ? withReceipt(event, dispatched.id)
                        : event,
                  );
                }
                // Event engines acknowledge dispatch with the submitted message. A bare start, resume or rejected branch consumes nothing.
                if (history === 'events' && 'request' in source && !source.request.input.resume?.length) {
                  const input = source.request.input;
                  const review = reviewBatchOf(input.forwardedProps);
                  const user = review && newestUserMessage(input.messages);
                  if (review && user && newestUserMessage(start.input?.messages ?? [])?.id === user.id)
                    await this.changes
                      ?.clearComments(threadId, review.comments)
                      .catch((error) =>
                        logger.warn(`Could not clear sent review comments for ${threadId}: ${String(error)}`),
                      );
                }
                started = true;
                for (const queued of beforeStart.splice(0)) await emit(queued);
                await this.flushComposer(threadId, emit);
              });
            else write(event);
          },
          error: (error) => enqueue(() => fail(error instanceof Error ? error.message : String(error), 'error')),
          complete: () => enqueue(() => fail('The run ended without a result.', 'INCOMPLETE_STREAM')),
        });
        if (!accepting || this.active.get(threadId) !== active) active.upstream.unsubscribe();
      } catch (error) {
        enqueue(() => fail(error instanceof Error ? error.message : String(error), 'error'));
      }
    };
    active.drain = initialize().catch(storageFailed);
    return out.asObservable();
  }

  connect(request: AgentRunnerConnectRequest): Observable<BaseEvent> {
    const backgroundRunner = this.background;
    if (!backgroundRunner) return this.connectForeground(request);
    return defer(() => this.isBackground(request)).pipe(
      switchMap((background) => (background ? backgroundRunner.connect(request) : this.connectForeground(request))),
    );
  }

  private connectForeground(request: AgentRunnerConnectRequest): Observable<BaseEvent> {
    const { threadId } = request;
    const projection = this.projections.find(({ header }) => request.headers?.[header] === '1');
    return new Observable<BaseEvent>((subscriber) => {
      let follow: Subscription | undefined;
      let closed = false;

      void (async () => {
        const row = await this.threads.get(threadId);
        this.engines.resolve(row?.harness).assertHost?.();
        await this.ensureCurrent(threadId);
        if (closed) return;
        if (this.destroyed) {
          subscriber.complete();
          return;
        }
        // Older versions wrote the final snapshot twice, so the incremental compaction window missed the run's
        // deltas. Repair oversized idle logs before replaying thousands of tiny chunks into the renderer.
        const hydrate = request.headers?.[THREAD_HYDRATION_HEADER] === '1';
        if (!hydrate && !this.hasLivePrompt(threadId) && (await this.log.count(threadId)) > COMPACTION.maxRows) {
          await this.withThreadGate(threadId, async () => {
            if (!this.destroyed && !this.hasLivePrompt(threadId))
              await this.compactor.compact(threadId, { full: true });
          });
        }
        await this.flushComposer(threadId);
        await this.withThreadGate(threadId, () => this.expireOrphanedInterrupt(threadId));
        const admitted = this.active.get(threadId);
        if (admitted?.upstream) await admitted.drain;
        await this.withThreadGate(threadId, async () => {
          // Subscribe before asynchronous reads, buffer until the replay watermark is known.
          let run = this.active.get(threadId);
          const buffered: { seq?: number; event: BaseEvent }[] = [];
          let replaying = true;
          let completed = false;
          let last = 0;
          if (run)
            follow = run.live.subscribe({
              next: (item) => {
                if (replaying) buffered.push(item);
                else if (item.seq === undefined || item.seq > last)
                  subscriber.next(projection ? projection.event(item.event) : item.event);
              },
              complete: () => {
                completed = true;
                if (!replaying) subscriber.complete();
              },
            });
          const after = await this.log.resolveCursor(threadId, request.headers?.[REPLAY_CURSOR_HEADER]);
          const stored =
            after === undefined ? await this.log.read(threadId) : await this.log.readAfter(threadId, after);
          // A run may reserve itself during the async read, but admission waits on this gate.
          // Attach before releasing it, so that run's first durable event cannot slip through.
          if (!run) {
            run = this.active.get(threadId);
            if (run)
              follow = run.live.subscribe({
                next: (item) => {
                  if (replaying) buffered.push(item);
                  else if (item.seq === undefined || item.seq > last)
                    subscriber.next(projection ? projection.event(item.event) : item.event);
                },
                complete: () => {
                  completed = true;
                  if (!replaying) subscriber.complete();
                },
              });
          }
          subscriber.next({
            type: EventType.CUSTOM,
            name: REPLAY_RESET_EVENT,
            value: { reset: after === undefined, ...(hydrate ? { running: !!run } : {}) },
          } as BaseEvent);
          if (hydrate && (after === undefined || stored.length > 0)) {
            // This is a state transfer, not a replay. Keep the durable AG-UI log unchanged, including
            // unfinished tool arguments. Read/project/join synchronously so no new event can fall in a gap.
            const history = after === undefined ? stored : await this.log.read(threadId);
            const seq = history.at(-1)?.seq ?? 0;
            last = seq;
            // While ACP checks a draft there is no RUN_STARTED in the log yet. Finish the
            // history lifecycle before the live stream delivers the actual start and prompt.
            const joining =
              run && history.some((row) => row.runId === run.runId && row.event.type === EventType.RUN_STARTED)
                ? run
                : undefined;
            const runId = joining?.runId ?? history.at(-1)?.runId ?? `hydrate-${threadId}`;
            subscriber.next({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
            const value = hydrateThread(history.map((row) => replayEvent(row.event)));
            value.view.promptActive = this.hasLivePrompt(threadId);
            const snapshot = {
              type: EventType.CUSTOM,
              name: THREAD_HYDRATION_EVENT,
              value: { ...(projection ? projection.hydration(value) : value), running: !!run },
            } as BaseEvent;
            subscriber.next(this.withCursor(threadId, seq, snapshot));
            if (!joining) {
              const terminal = [...history].reverse().find((row) => isTerminal(row.event))?.event;
              const outcome =
                terminal?.type === EventType.RUN_FINISHED
                  ? (terminal as { outcome?: unknown }).outcome
                  : { type: 'success' };
              subscriber.next(
                this.withCursor(threadId, seq, {
                  type: EventType.RUN_FINISHED,
                  threadId,
                  runId,
                  outcome,
                  result: {
                    aborted:
                      terminal?.type === EventType.RUN_FINISHED &&
                      (terminal as { result?: { aborted?: boolean } }).result?.aborted === true,
                  },
                } as BaseEvent),
              );
            }
          } else if (!hydrate) {
            for (const { seq, event } of stored) subscriber.next(this.withCursor(threadId, seq, replayEvent(event)));
          }
          last = Math.max(last, stored.at(-1)?.seq ?? after ?? 0);
          replaying = false;
          for (const item of buffered)
            if (item.seq === undefined || item.seq > last)
              subscriber.next(projection ? projection.event(item.event) : item.event);
          if (!run || completed) subscriber.complete();
        });
      })().catch((error) => subscriber.error(error));

      return () => {
        closed = true;
        follow?.unsubscribe();
      };
    });
  }

  private withCursor(threadId: string, seq: number, event: BaseEvent): BaseEvent {
    return { ...event, metadata: { ...event.metadata, [REPLAY_CURSOR_METADATA]: this.log.cursor(threadId, seq) } };
  }

  async isRunning(request: AgentRunnerIsRunningRequest): Promise<boolean> {
    if (await this.isBackground(request))
      return Promise.resolve((this.background as NonNullable<typeof this.background>).isRunning(request.threadId));
    return this.active.has(request.threadId) || this.engines.isRunning(request.threadId);
  }

  /**
   * Aborts pi's current run. The adapter then ends the stream with `RUN_FINISHED { result: { aborted } }`
   * which closes the run through the normal path. A thread that is blocked in an extension
   * dialog has no run at the moment (the run ended in an interrupt) but pi is still busy: stopping dismisses
   * the dialog and aborts pi, and the client's answer to the interrupt then ends as a stopped run.
   */
  async stop(request: AgentRunnerStopRequest): Promise<boolean> {
    if (await this.isBackground(request)) return (this.background as NonNullable<typeof this.background>).stop(request);
    const { threadId } = request;
    const provider = this.engines.resolve((await this.threads.get(threadId))?.harness);
    provider.assertHost?.();
    const run = this.active.get(threadId);
    if (!run) {
      // Recheck ownership under the same gate as replay and engine switches. A delayed
      // stop from a previous turn must never dismiss a newer approval.
      return this.withThreadGate(threadId, async () => {
        const { dialogs, suspendedRunId } = provider.state(threadId);
        if (!suspendedRunId && !dialogs.length) return false;
        if (request.runId !== undefined) {
          const owner = suspendedRunId ?? (await this.log.lastRun(threadId))?.runId;
          if (owner !== request.runId) return false;
        }
        if (this.active.has(threadId)) return false;
        await provider.stop(threadId);
        if (suspendedRunId) await this.closeInterrupt(threadId, true, suspendedRunId);
        return true;
      });
    }
    if (request.runId !== undefined && request.runId !== run.runId) return false;
    run.controller.abort();
    logger.warn(
      `RUN_STOP ${JSON.stringify({ pid: process.pid, threadId: request.threadId, runId: run.runId, reason: 'stop-request' })}`,
    );
    await run.stop();
    await run.drain;
    return true;
  }

  signalFor(threadId: string): AbortSignal | undefined {
    return this.active.get(threadId)?.controller.signal;
  }

  /**
   * The agent asks this just before pi gets a prompt (the thread is prepared, nothing written yet): the folder's snapshot is taken first, so the
   * run has its "before". `false` when the run was stopped meanwhile: pi never gets the prompt.
   */
  async beforePrompt(threadId: string): Promise<boolean> {
    await this.snapshots?.whenStarted(threadId);
    return !this.destroyed && !this.active.get(threadId)?.controller.signal.aborted;
  }

  private piWorks(threadId: string): boolean {
    return this.sessions.has(threadId) && this.sessions.isStreaming(threadId);
  }

  /** Resolves once pi works on a prompt of the thread, or `active` is no longer the thread's run (it ended), or it was stopped. */
  private untilPiTakesPrompt(threadId: string, active: ActiveRun): Promise<void> {
    return new Promise((resolve) => {
      const look = (): void => {
        if (this.active.get(threadId) !== active || active.controller.signal.aborted || this.piWorks(threadId))
          return resolve();
        setTimeout(look, PROMPT_LOOK_MS).unref();
      };
      look();
    });
  }

  /**
   * The leaf moved or an entry was appended outside a run: the log gets a run of its own that carries a
   * `MESSAGES_SNAPSHOT` of the new active branch and a `pi.tree` signal, so the next `connect()` replays the transcript
   * of the branch the thread is on now, and our bookkeeping (leaf, fork count, log validity) follows. A thread that runs
   * is left alone: its own run records the tree when it ends.
   */
  publishBranch(threadId: string): Promise<void> {
    return this.trackMaintenance(this.withThreadGate(threadId, () => this.writeBranch(threadId)));
  }

  private async writeBranch(threadId: string): Promise<void> {
    if (this.destroyed) return;
    if (this.hasLivePrompt(threadId)) return;
    const entries = this.sessionEntries(threadId);
    if (!entries) return;
    const runId = `tree-${randomUUID()}`;
    const leafId = this.sessions.leafId(threadId);
    const events = [
      { type: EventType.RUN_STARTED, threadId, runId },
      messagesSnapshot(await this.sessionMessages(threadId, entries)),
      { type: EventType.CUSTOM, name: 'pi.tree', value: { leafId, changed: leafId ? [leafId] : [] } },
      { type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: 'success' } },
    ] as BaseEvent[];
    for (const event of events) await this.log.append(threadId, runId, event);
    try {
      await this.compact(threadId);
    } catch (error) {
      logger.warn(
        `Compacting the log of ${threadId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await this.recordTree(threadId);
  }

  /**
   * Extensions can register toolbar actions and suggestions (`pi.composer`) while no run listens: at `session_start` when the
   * session is opened for the command list, or on `/reload`. They are part of the thread's replay like the other `pi.*` signals.
   * Registrations that arrive together are written together (see `flushComposer`).
   */
  private publishUiEvent(threadId: string, event: PiUiEvent): void {
    if (event.kind !== 'composer') return;
    const queued = this.pendingComposer.get(threadId);
    if (queued) {
      queued.registrations.push(event.registration);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        await this.flushComposer(threadId);
      } catch (error) {
        logger.error(`Writing toolbar registrations for ${threadId} failed: ${String(error)}`);
      }
    }, COMPOSER_BATCH_MS);
    timer.unref();
    this.pendingComposer.set(threadId, { timer, registrations: [event.registration] });
  }

  /**
   * Writes the queued registrations that change what the log already says: into the run that is going when there is one (that run
   * opened the session), else into one small run of their own, so the next `connect()` replays them. `connect()` flushes first.
   */
  private flushComposer(threadId: string, write?: (event: BaseEvent) => Promise<void>): Promise<void> {
    return this.trackMaintenance(this.withThreadGate(threadId, () => this.writeComposer(threadId, write)));
  }

  /** Thread-local admission/maintenance gate; no lock on unrelated threads or the database worker. */
  private withThreadGate<T>(threadId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.threadGates.get(threadId) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(work);
    this.threadGates.set(threadId, pending);
    void pending.then(
      () => {
        if (this.threadGates.get(threadId) === pending) this.threadGates.delete(threadId);
      },
      () => {
        if (this.threadGates.get(threadId) === pending) this.threadGates.delete(threadId);
      },
    );
    return pending;
  }

  private trackMaintenance(pending: Promise<void>): Promise<void> {
    this.maintenance.add(pending);
    void pending.then(
      () => this.maintenance.delete(pending),
      () => this.maintenance.delete(pending),
    );
    return pending;
  }

  private async writeComposer(threadId: string, write?: (event: BaseEvent) => Promise<void>): Promise<void> {
    if (this.destroyed) return;
    const queued = this.pendingComposer.get(threadId);
    if (!queued) return;
    // A synthetic toolbar run would replace the suspended run's interrupt with a success outcome.
    // Keep these registrations for the next real run, which flushes them after RUN_STARTED.
    // Cancel the timer even when deferring. It must not flush between the last answer and resume admission.
    clearTimeout(queued.timer);
    if (!this.active.has(threadId) && this.hasLivePrompt(threadId)) return;
    this.pendingComposer.delete(threadId);
    if (!(await this.threads.get(threadId))) return;
    const state = await this.composerState(threadId);
    const fresh: ComposerRegistration[] = [];
    for (const registration of queued.registrations) {
      if (!composerChanges(state, registration)) continue;
      fresh.push(registration);
      if (registration.op === 'remove') state.delete(registration.id);
      else state.set(registration.id, registration);
    }
    if (fresh.length === 0) return;
    const events = fresh.flatMap((registration) => mapUiEvent({ kind: 'composer', registration }));
    const active = this.active.get(threadId);
    if (active?.emit) {
      if (write) for (const event of events) await write(event);
      else events.forEach(active.emit);
      return;
    }
    const runId = `composer-${randomUUID()}`;
    const run = [
      { type: EventType.RUN_STARTED, threadId, runId },
      ...events,
      { type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: 'success' } },
    ] as BaseEvent[];
    for (const e of run) await this.log.append(threadId, runId, e);
  }

  /** The toolbar registrations the replay log holds for a thread, by id, as a client reducing the log ends up with them. */
  async composerState(threadId: string): Promise<Map<string, ComposerRegistration>> {
    return foldComposer((await this.log.read(threadId)).map((stored) => stored.event));
  }

  // ---- internals

  /** The leaf the app is on, the thread's fork count and the log's validity against the file as it is now. */
  private async recordTree(threadId: string): Promise<void> {
    const row = await this.threads.get(threadId);
    const source = this.sessions.openTree(threadId);
    if (!row || !source) return;
    const mtime = sessionMtime(row.sessionPath);
    await this.threads.setLeaf(threadId, source.leafId, mtime);
    await this.threads.setForkCount(threadId, buildSessionTree(source.entries, source.leafId).forks, mtime);
    if (mtime !== null) await this.threads.setLogMtime(threadId, mtime);
  }

  /** Writes the run's tail: snapshot from pi's file, terminal event, then compaction and bookkeeping. */
  private async endRun(
    threadId: string,
    active: ActiveRun,
    terminal: BaseEvent,
    emit: (event: BaseEvent) => Promise<void>,
  ): Promise<void> {
    if (isInterrupt(terminal)) {
      // pi is still inside its prompt, waiting for an answer: the session file is not at a boundary yet, so
      // the log keeps the stream as it was (no snapshot, no compaction) and the next run continues it.
      await emit(terminal);
      await this.log.endRun(active.runId, 'finished');
      // The prompt is still alive, but its persisted entries are already represented by this run's stream.
      if (active.history === 'pi-session') await this.recordTree(threadId);
      return;
    }
    // Local non-Pi engines have no Pi file to rebuild from. Fold the complete durable history before allowing compaction.
    const history =
      active.history === 'events'
        ? hydrateThread((await this.log.read(threadId)).map(({ event }) => event)).messages
        : undefined;
    const snapshot = history ? messagesSnapshot(history) : await this.snapshotFromSession(threadId);
    // The log gets the snapshot in front of the terminal event. Live clients get it too: the messages they streamed
    // carry provisional ids, and everything that addresses a message later (the thumbs, regenerate, branch navigation, Edit) needs
    // the pi entry ids the snapshot names. CopilotKit's message view keeps a row's element across such an id change.
    if (snapshot) {
      // emit stores the event too. A second append would make the compactor start at this same run's snapshot.
      await emit(snapshot);
    }
    await emit(terminal);

    await this.log.endRun(
      active.runId,
      isAborted(terminal) || (terminal as { code?: string }).code === 'aborted'
        ? 'aborted'
        : terminal.type === EventType.RUN_FINISHED
          ? 'finished'
          : 'error',
    );
    try {
      await this.compact(threadId);
    } catch (error) {
      logger.warn(
        `Compacting the log of ${threadId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const row = await this.threads.get(threadId);
    if (history) {
      await this.threads.recordRunEnd(threadId, transcriptFacts(history));
    } else if (row) {
      const entries = this.sessionEntries(threadId);
      const open = this.sessions.openTree(threadId);
      const first = entries && sessionToMessages(entries).find((m) => m.role === 'user');
      await this.threads.recordRunEnd(threadId, {
        logMtime: sessionMtime(row.sessionPath),
        messageCount: entries?.filter((e) => e.type === 'message').length ?? row.messageCount,
        preview: first && typeof first.content === 'string' ? first.content.slice(0, 200) : undefined,
        ...(open ? { lastLine: lastAssistantLine(open.entries, open.leafId) } : {}),
      });
      await this.recordTree(threadId);
    }
  }

  /**
   * A log that ends in an interrupt belongs to a session that is waiting for an answer. If this process
   * does not hold that session (the app was restarted) nobody can ever answer: close the log as aborted
   * instead of showing a question that goes nowhere.
   */
  private async expireOrphanedInterrupt(threadId: string): Promise<void> {
    if (this.hasLivePrompt(threadId)) return;
    await this.closeInterrupt(threadId, false);
  }

  private async closeInterrupt(threadId: string, stopped: boolean, expectedRunId?: string): Promise<void> {
    if (this.destroyed) return;
    await this.interrupts.close(threadId, stopped, expectedRunId);
  }

  /** What `sessionToMessages` needs besides the file: which MCP tools link an app (only an open session knows). */
  private sessionOptions(threadId: string): { mcpApp?: (server: string, tool: string) => string | undefined } {
    const mcpApp = this.sessions.mcpAppLookup(threadId);
    return mcpApp ? { mcpApp } : {};
  }

  private sessionEntries(threadId: string): ReturnType<PiSessionService['branch']>['entries'] | undefined {
    try {
      return this.sessions.branch(threadId).entries;
    } catch {
      return undefined; // the session is not open (it failed to open)
    }
  }

  /** Reattach display-only rows to imported text using the current branch's native entry IDs. */
  private async sessionMessages(threadId: string, entries: Parameters<typeof sessionToMessages>[0]) {
    const messages = nativeMessages(entries, this.sessionOptions(threadId));
    if (!entries.some((entry) => entry.type === 'custom' && entry['customType'] === 'pi-kit.engine-import'))
      return messages;
    return withDisplay(messages, await this.threads.engineDisplay(threadId));
  }

  private async snapshotFromSession(threadId: string): Promise<BaseEvent | undefined> {
    const entries = this.sessionEntries(threadId);
    // Only turns already settled at this synchronous branch read are covered by this snapshot.
    if (entries && this.pendingTurns.has(threadId) && !this.sessions.isStreaming(threadId))
      this.pendingTurns.delete(threadId);
    return entries && messagesSnapshot(await this.sessionMessages(threadId, entries));
  }

  private async compact(threadId: string): Promise<void> {
    const result = await this.compactor.compact(threadId);
    if (result.collapsed > 0) logger.log(`Collapsed ${result.collapsed} rows of old runs from the log of ${threadId}.`);
  }

  /**
   * Makes the stored log match what is in pi's session file: if the file is newer than the log, or
   * the thread has no log yet, the log is rebuilt as one `MESSAGES_SNAPSHOT` of the file's active
   * branch. This is also how CLI-created sessions get their history without ever having run here.
   */
  private ensureCurrent(threadId: string): Promise<void> {
    return this.trackMaintenance(this.withThreadGate(threadId, () => this.reconcileCurrent(threadId)));
  }

  private async reconcileCurrent(threadId: string): Promise<void> {
    if (this.hasLivePrompt(threadId)) return;
    const row = await this.threads.get(threadId);
    if (!row) return;
    await this.threads.touchOpened(threadId);
    if (!row.sessionPath) return;
    const mtime = sessionMtime(row.sessionPath);
    const hasLog = (await this.log.count(threadId)) > 0;
    if (mtime === null) return; // a draft without a file: nothing to show
    if (hasLog && row.logMtime !== null && mtime <= row.logMtime) return;

    const session = await this.sessions.readSession(
      row.sessionPath,
      row.leafMtime === mtime ? (row.leafId ?? undefined) : undefined,
    );
    if (this.hasLivePrompt(threadId)) return; // a prompt started or suspended while the file was being read
    await this.log.clear(threadId);
    const runId = `history-${mtime}`;
    const messages = await this.sessionMessages(threadId, session.entries);
    // Clearing the log also dropped the toolbar registrations; the open session still holds them.
    const composer = this.sessions
      .composerRegistrations(threadId)
      .flatMap((registration) => mapUiEvent({ kind: 'composer', registration }));
    const events = [
      { type: EventType.RUN_STARTED, threadId, runId },
      messagesSnapshot(messages),
      ...composer,
      { type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: 'success' } },
    ] as BaseEvent[];
    for (const event of events) await this.log.append(threadId, runId, event);
    await this.threads.setLogMtime(threadId, mtime);
  }

  /** A suspended AG-UI run still belongs to pi's live prompt. Its stream contains control state absent from the session file. */
  private hasLivePrompt(threadId: string): boolean {
    return (
      this.active.has(threadId) ||
      this.engines.hasLivePrompt(threadId) ||
      (this.sessions.has(threadId) && this.sessions.isStreaming(threadId))
    );
  }
}

/** What a run that was stopped before pi got it says: it started, and it was stopped. */
function stoppedRun(threadId: string, runId: string) {
  return of(
    { type: EventType.RUN_STARTED, threadId, runId } as BaseEvent,
    { type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } } as BaseEvent,
  );
}
