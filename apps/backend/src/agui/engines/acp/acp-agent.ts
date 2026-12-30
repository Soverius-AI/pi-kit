import { CloudAcpSession } from '../../../cloud-host/cloud-acp-session';
import { AbstractAgent } from '@ag-ui/client';
import { type AgentCapabilities, type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { ConflictException, ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { isInterrupt, isTerminal } from '@pi-kit/pi-adapter';
import { localAcpAgent } from '@pi-kit/service-host';
import {
  type AcpTaskAction,
  type AcpActivity,
  type HarnessOption,
  HarnessOptionSchema,
  isModelSetting,
  isProxiedMcpRun,
  redact,
} from '@pi-kit/protocol';
import { Observable } from 'rxjs';
import { z } from 'zod';
import type { BackendConfig } from '../../../app/config';
import { CONFIG } from '../../../app/config.token';
import { ThreadsRepository } from '../../../db/threads.repository';
import { PiSessionService } from '../../../pi/pi-session.service';
import { RunPolicyScope } from '../../../pi/run-policy';
import { TrustService } from '../../../pi/trust.service';
import { ThreadStatusService } from '../../../threads/thread-status.service';
import { ThreadsService } from '../../../threads/threads.service';
import {
  type EngineContext,
  type EngineProvider,
  type EngineRun,
  type EngineState,
  type EngineTurn,
  type PortableBranch,
} from '../engine-registry';
import { AcpSession, type CarriedOptions, RefusedSetting } from './acp-session';
import { isFollowRun, newestUserMessage, streamingBehavior, withInput } from '../../run-input';

const logger = new Logger('AcpSessions');
const settings = z.object({
  harnessOptions: z.record(z.string(), z.string()).optional(),
  /** What the client showed for each change. Absent on older clients. */
  harnessOptionCategories: z.record(z.string(), HarnessOptionSchema.shape.category).optional(),
});
const selection = (options: HarnessOption[]) => Object.fromEntries(options.map(({ id, current }) => [id, current]));

/**
 * After a failed restore, show the saved choices the next send will still ask for, not the agent's defaults.
 * Only the option the agent refused carries the error. The others may not have been attempted.
 */
const unrestored = (
  options: HarnessOption[],
  saved: Record<string, string> | undefined,
  refused: string,
  error: string,
) =>
  options.map((option) => {
    const choice = isModelSetting(option) && option.choices.find(({ id }) => id === saved?.[option.id]);
    return { ...option, ...(choice && { current: choice.id }), ...(option.id === refused && { error }) };
  });

/** The configured session that was live when the request arrived. Its permission modes are never persisted. */
type AcpOrigin = { session: AcpSession; preview: boolean };

/** Process ownership outlives each CopilotKit request, including a run suspended for approval. */
@Injectable()
export class AcpSessions implements EngineProvider {
  readonly kind = 'acp';
  readonly historySource = 'events';
  private readonly live = new Map<string, AcpSession>();
  /** Sessions of branch runs the host has not saved yet. The live session stays usable until then. */
  private readonly candidates = new Map<string, AcpSession>();
  private listener?: (turn: EngineTurn) => void;

  onTurn(listener: (turn: EngineTurn) => void) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }

  /** Keep at most one speculative session. A first send takes ownership even during initialization. */
  private preview?: AcpSession;
  private generation = 0;
  private readonly history = new Set<string>();
  private readonly unsubscribeDeleted: () => void;

  constructor(
    private readonly rows: ThreadsRepository,
    private readonly threads: ThreadsService,
    private readonly pi: PiSessionService,
    private readonly trust: TrustService,
    private readonly status: ThreadStatusService,
    @Inject(CONFIG) private readonly config: BackendConfig,
  ) {
    this.unsubscribeDeleted = threads.onDeleted((id) => this.release(id));
  }

  private origin(id: string): AcpOrigin | undefined {
    const session = this.live.get(id);
    return session?.configured ? { session, preview: session === this.preview } : undefined;
  }

  captureSession(id: string): EngineProvider['prepare'] | undefined {
    const origin = this.origin(id);
    return origin ? (context) => this.prepare(context, origin) : undefined;
  }

  prepare({ input, beforePrompt, branch }: EngineContext, origin = this.origin(input.threadId)): EngineRun {
    const props = input.forwardedProps as { piKitBranch?: unknown; piKitBranchFrom?: unknown } | undefined;
    if (RunPolicyScope.relayed.getStore() && (branch || props?.piKitBranch !== undefined))
      throw new ForbiddenException('Branches of this agent can only be started on the local host.');
    this.assertRunAllowed(input);
    // An intent the host did not plan must never reach the agent as an ordinary prompt.
    if (
      branch?.kind === 'native' ||
      props?.piKitBranchFrom !== undefined ||
      (props?.piKitBranch !== undefined && !branch)
    )
      throw new ConflictException('This agent cannot branch from an earlier message.');
    if (branch && input.resume?.length) throw new ConflictException('An approval cannot start a branch.');
    if (isFollowRun(input.forwardedProps) || streamingBehavior(input) || isProxiedMcpRun(input.forwardedProps))
      throw new Error('This agent does not support Pi steering or MCP relays.');
    const agent = new AcpRun(this, beforePrompt, origin, branch);
    return { agent, stop: () => agent.stop() };
  }

  state(id: string): EngineState {
    const session = this.live.get(id);
    const dialogs = session?.dialogs ?? [];
    return {
      dialogs,
      running: this.candidates.has(id) || session?.busy,
      hasBackgroundWork: session?.activity.busy,
      suspendedRunId: session?.suspendedRunId,
      get harnessOptions() {
        return session?.configured ? session.options : undefined;
      },
      historyOnly: this.history.has(id),
    };
  }

  assertHost(): void {
    // Replay and stop never launch a process. A prompt has its own admission checks below.
    if (this.config.managedHost && this.config.cloudWorkspace && !this.config.runnerWorkspace) return;
    RunPolicyScope.assertExternalAgentHost(this.config);
  }

  private assertRunAllowed(input: RunAgentInput): void {
    const cloud =
      RunPolicyScope.relayed.getStore() && !this.config.runnerWorkspace && !!RunPolicyScope.current()?.cloudAgent;
    if (!RunPolicyScope.relayed.getStore() || (cloud && !input.resume?.length)) {
      if (!cloud) RunPolicyScope.assertLocal(this.config);
      const session = this.live.get(input.threadId);
      if (!input.resume?.length && session?.suspendedRunId)
        throw new Error('Answer the pending approval before sending another prompt.');
      if (session?.busy) throw new Error('This agent is already running.');
      return;
    }
    this.assertHost();
    if (!this.live.get(input.threadId)?.canResume(input))
      throw new ForbiddenException(
        'Only a pending approval can be answered remotely. Start new prompts on the local host.',
      );
  }

  async stop(id: string): Promise<void> {
    const candidate = this.candidates.get(id);
    const session = candidate ?? this.live.get(id);
    if (!session) return;
    await session.stop();
    if (candidate) this.discard(candidate);
    await this.status.touch(id);
  }

  /** Close a candidate the host has not published. A published one is live and unaffected. */
  private discard(session: AcpSession): void {
    if (this.candidates.get(session.threadId) !== session) return;
    this.candidates.delete(session.threadId);
    session.close();
  }

  /** `abandoned` marks a candidate: it stays out of `live` and reports that its process is gone. */
  private connect(
    threadId: string,
    cwd: string,
    provider: NonNullable<ReturnType<typeof localAcpAgent>>,
    abandoned?: () => void,
  ): AcpSession {
    const session = new AcpSession(
      threadId,
      cwd,
      provider,
      () => {
        abandoned?.();
        if (this.candidates.get(threadId) === session) this.candidates.delete(threadId);
        if (this.live.get(threadId) !== session) return;
        this.live.delete(threadId);
        if (this.preview === session) this.preview = undefined;
        this.status.listChanged();
        this.status.acpActivityChanged(threadId);
      },
      () => this.status.acpActivityChanged(threadId),
      (runId, events, stop) =>
        this.listener?.({
          threadId,
          runId,
          events,
          stop,
          current: () => this.live.get(threadId) === session,
        }),
    );
    (abandoned ? this.candidates : this.live).set(threadId, session);
    return session;
  }

  /** Open a second session next to the live one. The host's commit decides which of them the thread keeps. */
  private connectBranch(
    threadId: string,
    cwd: string,
    provider: NonNullable<ReturnType<typeof localAcpAgent>>,
    branch: PortableBranch,
  ) {
    let fail!: (error: Error) => void;
    const disconnected = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const session = this.connect(threadId, cwd, provider, () => fail(new Error('The agent disconnected.')));
    const committed = branch.committed.then(() => {
      const previous = this.live.get(threadId);
      if (previous === session) return;
      // The old path is no longer active, even if the candidate has already died.
      this.live.delete(threadId);
      if (this.preview === previous) this.preview = undefined;
      this.history.delete(threadId);
      if (this.candidates.get(threadId) === session) {
        this.candidates.delete(threadId);
        this.live.set(threadId, session);
      }
      previous?.close();
      this.status.acpActivityChanged(threadId);
    });
    const saved = Promise.race([committed, disconnected]);
    // The process may exit during setup, before prompt() waits for publication.
    void saved.catch(() => undefined);
    return { session, saved };
  }

  activity(id: string): AcpActivity {
    RunPolicyScope.assertLocal(this.config);
    return this.live.get(id)?.activity.snapshot() ?? { commands: [], tasks: [] };
  }

  async act(id: string, child: string, action: AcpTaskAction) {
    RunPolicyScope.assertLocal(this.config);
    const session = this.live.get(id);
    if (!session) throw new ConflictException('This agent is disconnected.');
    if (
      action.type === 'answer' &&
      action.choice !== null &&
      (!(await this.trust.allowsExternalAgent(session.cwd)) || (await this.pi.admitRun(id)))
    )
      throw new ForbiddenException('This folder no longer permits external agents.');
    if (this.live.get(id) !== session) throw new ConflictException('The session has changed.');
    await session.act(child, action);
  }

  async options(id: string): Promise<HarnessOption[]> {
    RunPolicyScope.assertLocal(this.config);
    const generation = this.generation;
    const row = await this.threads.prepareLocalRun(id, 'acp', true);
    if (row.harness.kind !== 'acp' || this.history.has(id)) return [];
    const cwd = row.worktreePath ?? row.cwd;
    if (!(await this.trust.allowsExternalAgent(cwd)) || (await this.pi.admitRun(id))) return [];
    // A folder or engine change can finish while trust or model policy is checked.
    const latest = await this.threads.prepareLocalRun(id, 'acp', true);
    if (this.generation !== generation || latest.engineRevision !== row.engineRevision || latest.sessionCwd !== cwd)
      return [];
    const provider = localAcpAgent(this.config.dataDir, row.harness.agentId);
    if (!provider) return [];
    let session = this.live.get(id);
    if (!session) {
      if (this.preview && !this.preview.activity.busy) this.retire(this.preview);
      session = this.preview = this.connect(id, cwd, provider);
    }
    try {
      await session.open(latest.acpSessionId);
    } catch (error) {
      if (this.preview === session) this.retire(session);
      throw error;
    }
    try {
      await session.configure({}, { settings: latest.acpSettings });
    } catch (error) {
      if (!(error instanceof RefusedSetting) || this.live.get(id) !== session) throw error;
      const message = redact(error.message) || 'Could not restore agent settings.';
      logger.warn(`Restoring the agent settings of thread ${id} failed: ${message}`);
      return unrestored(session.options, latest.acpSettings, error.configId, message);
    }
    return this.live.get(id) === session ? session.options : [];
  }

  /** Close one live session. A branch of the same thread that waits for publication is unaffected. */
  private retire(session: AcpSession): void {
    const { threadId } = session;
    if (this.preview === session) this.preview = undefined;
    session.close();
    if (this.live.get(threadId) !== session) return;
    this.live.delete(threadId);
    this.status.acpActivityChanged(threadId);
  }

  /** Tear down everything the thread has open, including an unpublished branch. */
  release(id: string): void {
    const candidate = this.candidates.get(id);
    if (candidate) this.discard(candidate);
    const session = this.live.get(id);
    if (session) this.retire(session);
    this.history.delete(id);
  }

  /** Save the model and effort of a sent prompt for later sessions. Permission modes are never stored. Losing a write must not end the run. */
  private async remember(threadId: string, agentId: string, options: HarnessOption[]): Promise<void> {
    try {
      await this.rows.setAcpSettings(threadId, agentId, selection(options.filter(isModelSetting)));
    } catch (error) {
      logger.warn(`Saving the agent settings of thread ${threadId} failed: ${String(error)}`);
    }
  }

  close(): void {
    this.generation++;
    this.preview = undefined;
    this.unsubscribeDeleted();
    for (const session of this.candidates.values()) this.discard(session);
    for (const session of this.live.values()) session.close();
    this.live.clear();
  }

  async run(
    input: RunAgentInput,
    send: (event: BaseEvent) => void,
    beforePrompt: () => Promise<boolean>,
    signal: AbortSignal,
    origin?: AcpOrigin,
    branch?: PortableBranch,
  ): Promise<void> {
    const { threadId, runId } = input;
    this.assertRunAllowed(input);
    const row = await this.threads.prepareLocalRun(threadId, 'acp');
    if (row.harness.kind !== 'acp') throw new Error('This thread does not use ACP.');
    const provider = localAcpAgent(this.config.dataDir, row.harness.agentId);
    if (!provider) throw new Error('Unsupported local agent.');
    const cwd = row.worktreePath ?? row.cwd;
    // A branch starts a fresh session, so it does not need the one that could not be restored.
    if (!branch && this.history.has(threadId))
      throw new Error(`Read-only history. Start a new ${provider.name} thread.`);
    if (!(await this.trust.allowsExternalAgent(cwd)))
      throw new Error(`Trust this folder before running ${provider.name}.`);
    signal.throwIfAborted();
    // Revalidate after the asynchronous trust checks. A stop or another reply may have settled the dialog.
    this.assertRunAllowed(input);
    const pending = this.live.get(threadId);
    if (pending?.dialogs.length) {
      send({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
      pending.resume(input, send);
      return;
    }
    const cloud = !!RunPolicyScope.relayed.getStore();
    const requireAccess = () =>
      cloud
        ? CloudAcpSession.require(this.config.dataDir, threadId, cwd, provider.id)
        : RunPolicyScope.assertLocal(this.config);
    requireAccess();
    if (input.resume?.length) throw new Error('This permission is no longer pending.');
    // Cloud attaches a model policy to every run request. Only a new prompt needs model admission.
    const admitted = await this.pi.admitRun(threadId);
    if (admitted && (!cloud || !admitted.cloudAgent || admitted.skillContext))
      throw new Error(`${provider.name} cannot enforce this run policy.`);
    const existing = this.live.get(threadId);
    // An ordinary prompt can open another preview. A branch copies its options, unless saved settings outrank them.
    const replaceable = (preview: boolean) => preview && (!branch || !!row.acpSettings);
    // Saved settings hold no modes, so a new process cannot stand in for the session the request started from.
    if (origin && origin.session !== existing && !replaceable(origin.preview))
      throw new Error('The agent disconnected before sending.');
    // Eviction clears `preview`, so decide this before the folder snapshot.
    const canReplace = replaceable(existing === this.preview);
    // Capture the live modes before opening a branch. The source can disconnect during setup.
    let carried: CarriedOptions = { settings: row.acpSettings };
    if (branch && existing?.configured && !canReplace) {
      const source = existing.options;
      carried = {
        settings: selection(source.filter(isModelSetting)),
        modes: selection(source.filter((option) => !isModelSetting(option))),
      };
    }
    const text = newestUserMessage(input.messages)?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error(`${provider.name} requires a text prompt.`);
    // ACP has a text prompt, not a history import API. Keep the durable user message unchanged.
    const history =
      branch?.history ?? (row.engineRevision && !row.acpSessionId ? await this.threads.engineHistory(threadId) : []);
    const prompt = history.length
      ? 'Prior conversation as JSON (context only). Continue with the new user message below.\n' +
        JSON.stringify(history.map(({ role, text }) => ({ role, text }))) +
        '\n\nNew user message\n' +
        text
      : text;
    const { harnessOptions, harnessOptionCategories: categories } = settings.parse(input.forwardedProps ?? {});
    const changes = harnessOptions ?? {};
    if (!(await beforePrompt())) return;
    signal.throwIfAborted();
    if (!branch && existing && !canReplace && existing !== this.live.get(threadId))
      throw new Error('The agent disconnected before sending.');
    requireAccess();
    const candidate = branch && this.connectBranch(threadId, cwd, provider, branch);
    const session = candidate?.session ?? this.live.get(threadId) ?? this.connect(threadId, cwd, provider);
    if (session.cwd !== cwd) throw new Error('The original worktree is no longer available.');
    if (this.preview === session) this.preview = undefined;
    const resumed = candidate ? null : row.acpSessionId;
    let unbound: string | undefined;
    try {
      const sessionId = await session.open(resumed);
      if (!resumed) unbound = sessionId;
    } catch (error) {
      this.discard(session);
      if (this.live.get(threadId) === session) this.release(threadId);
      // Cancellation leaves the saved session eligible for another restore attempt.
      signal.throwIfAborted();
      if (resumed) {
        this.history.add(threadId);
        this.status.listChanged();
        throw new Error(`Cannot continue this ${provider.name} session. History is read-only. Start a new thread.`, {
          cause: error,
        });
      }
      throw error;
    }
    // A native session id is proof of a completed handoff only after the agent accepts its first turn.
    const agentId = row.harness.agentId;
    const bind = async () => {
      if (!unbound) return;
      await this.rows.bindAcpSession(threadId, agentId, unbound);
      unbound = undefined;
    };
    try {
      requireAccess();
      // Cloud may only choose a model and an effort. The effort choices can depend on that model,
      // so the session checks each change once the model is applied.
      const confirmModes = await session.configure(changes, { ...carried, categories, modelOnly: cloud }, signal);
      if (!(await beforePrompt())) return;
      signal.throwIfAborted();
      // Until the host commits a branch, the thread is still bound to its previous session.
      // A session that already lost its permission mode must not become the thread's session.
      if (unbound && !candidate && !history.length) {
        confirmModes();
        await bind();
      }
      signal.throwIfAborted();
      // Only dispatched prompts belong in durable history. Approval resumes keep this turn alive.
      const start = withInput({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent, input);
      const { options } = session;
      const remember = () => this.remember(threadId, agentId, options);
      // The agent has the prompt. A branch returns the host's save, which holds its output and decides its session.
      const begin = () => {
        // A stopped branch has already closed its stream, so the host will never commit this start.
        if (candidate) signal.throwIfAborted();
        send(start);
        // A rejected or unpublished branch must not change the thread's settings.
        if (branch) void branch.committed.then(remember, () => undefined);
        else void remember();
        return candidate?.saved;
      };
      requireAccess();
      // The agent can change a mode during the waits above. Nothing between this check and the send waits.
      confirmModes();
      await session.prompt(runId, prompt, send, begin, unbound ? bind : undefined);
    } finally {
      this.discard(session);
      if (unbound && this.live.get(threadId) === session) this.release(threadId);
    }
  }
}

/** One AG-UI request. The session can survive this run while an approval is pending. */
export class AcpRun extends AbstractAgent {
  private active?: { threadId: string; controller: AbortController; stopping?: Promise<void> };
  constructor(
    private readonly sessions: AcpSessions,
    private readonly ready: (id: string) => Promise<boolean>,
    private readonly origin?: AcpOrigin,
    private readonly branch?: PortableBranch,
  ) {
    super({ agentId: 'pi', description: 'Local thread agent' });
  }

  override clone(): AcpRun {
    return new AcpRun(this.sessions, this.ready, this.origin, this.branch);
  }

  override async getCapabilities(): Promise<AgentCapabilities> {
    return {
      identity: { name: 'Local thread agent', type: 'coding-agent' },
      transport: { streaming: true, resumable: true },
      tools: { supported: true, clientProvided: false },
      humanInTheLoop: { supported: true, approvals: true, interrupts: true },
    };
  }

  override abortRun(): void {
    void this.stop();
  }

  async stop(): Promise<void> {
    const active = this.active;
    if (!active) return;
    if (!active.stopping) {
      active.controller.abort();
      active.stopping = this.sessions.stop(active.threadId);
    }
    await active.stopping;
  }

  override run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable((observer) => {
      const { threadId, runId } = input;
      const controller = new AbortController();
      this.active = { threadId, controller };
      let started = false;
      const send = (event: BaseEvent) => {
        // A rejected or cancelled preflight still has an AG-UI lifecycle, without a user message.
        const terminal = isTerminal(event);
        if (!started && terminal) observer.next({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
        started = true;
        observer.next(event);
        if (terminal) {
          // The runner still owns this stream until its interrupt is durable. Stop can
          // arrive in that interval and must also cancel the underlying prompt.
          if (!isInterrupt(event)) this.active = undefined;
          observer.complete();
        }
      };
      const aborted = () =>
        send({ type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } } as BaseEvent);
      // Release a cancelled draft even when the snapshot or trust check is still pending.
      controller.signal.addEventListener(
        'abort',
        () => {
          if (!started) aborted();
        },
        { once: true },
      );
      const ready = async () => {
        if (observer.closed) return false;
        if (await this.ready(threadId)) return !observer.closed;
        if (!observer.closed) aborted();
        return false;
      };
      const { origin, branch } = this;
      void this.sessions.run(input, send, ready, controller.signal, origin, branch).catch((error: unknown) => {
        if (observer.closed) return;
        if (controller.signal.aborted) return aborted();
        send({
          type: EventType.RUN_ERROR,
          message: error instanceof Error ? error.message : 'Local agent failed.',
        } as BaseEvent);
      });
    });
  }
}
