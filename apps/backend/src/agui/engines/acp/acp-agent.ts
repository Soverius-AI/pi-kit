import { CloudAcpSession } from '../../../cloud-host/cloud-acp-session';
import { AbstractAgent } from '@ag-ui/client';
import { type AgentCapabilities, type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { isInterrupt, isTerminal } from '@pi-kit/pi-adapter';
import { localAcpAgent } from '@pi-kit/service-host';
import { type AcpTaskAction, type AcpActivity, type HarnessOption, isProxiedMcpRun } from '@pi-kit/protocol';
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
import type { EngineContext, EngineProvider, EngineRun, EngineState, EngineTurn } from '../engine-registry';
import { AcpSession } from './acp-session';
import { isFollowRun, newestUserMessage, streamingBehavior, withInput } from '../../run-input';

const settings = z.object({ harnessOptions: z.record(z.string(), z.string()).optional() });

/** Process ownership outlives each CopilotKit request, including a run suspended for approval. */
@Injectable()
export class AcpSessions implements EngineProvider {
  readonly kind = 'acp';
  readonly historySource = 'events';
  private readonly live = new Map<string, AcpSession>();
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

  prepare({ input, beforePrompt }: EngineContext): EngineRun {
    this.assertRunAllowed(input);
    if (isFollowRun(input.forwardedProps) || streamingBehavior(input) || isProxiedMcpRun(input.forwardedProps))
      throw new Error('This agent does not support Pi steering or MCP relays.');
    const agent = new AcpRun(this, beforePrompt);
    return { agent, history: 'events', stop: () => agent.stop() };
  }

  state(id: string): EngineState {
    const session = this.live.get(id);
    const dialogs = session?.dialogs ?? [];
    return {
      dialogs,
      running: session?.busy,
      hasBackgroundWork: session?.activity.busy,
      suspendedRunId: session?.suspendedRunId,
      get harnessOptions() {
        return session?.ready ? session.options : undefined;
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
    const session = this.live.get(id);
    if (!session) return;
    await session.stop();
    await this.status.touch(id);
  }

  private connect(threadId: string, cwd: string, provider: NonNullable<ReturnType<typeof localAcpAgent>>): AcpSession {
    const session = new AcpSession(
      threadId,
      cwd,
      provider,
      () => {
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
          history: 'events',
          events,
          stop,
          current: () => this.live.get(threadId) === session,
        }),
    );
    this.live.set(threadId, session);
    return session;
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
      if (this.preview && !this.preview.activity.busy) this.release(this.preview.threadId);
      session = this.preview = this.connect(id, cwd, provider);
    }
    try {
      await session.open(latest.acpSessionId);
      return this.live.get(id) === session ? session.options : [];
    } catch (error) {
      if (this.preview === session) this.release(id);
      throw error;
    }
  }

  release(id: string): void {
    if (this.preview?.threadId === id) this.preview = undefined;
    this.live.get(id)?.close();
    if (this.live.delete(id)) this.status.acpActivityChanged(id);
    this.history.delete(id);
  }

  close(): void {
    this.generation++;
    this.preview = undefined;
    this.unsubscribeDeleted();
    for (const session of this.live.values()) session.close();
    this.live.clear();
  }

  async run(
    input: RunAgentInput,
    send: (event: BaseEvent) => void,
    beforePrompt: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<void> {
    const { threadId, runId } = input;
    this.assertRunAllowed(input);
    const row = await this.threads.prepareLocalRun(threadId, 'acp');
    if (row.harness.kind !== 'acp') throw new Error('This thread does not use ACP.');
    const provider = localAcpAgent(this.config.dataDir, row.harness.agentId);
    if (!provider) throw new Error('Unsupported local agent.');
    const cwd = row.worktreePath ?? row.cwd;
    if (this.history.has(threadId)) throw new Error(`Read-only history. Start a new ${provider.name} thread.`);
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
    const text = newestUserMessage(input.messages)?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error(`${provider.name} requires a text prompt.`);
    // ACP has a text prompt, not a history import API. Keep the durable user message unchanged.
    const history = row.engineRevision && !row.acpSessionId ? await this.threads.engineHistory(threadId) : [];
    const prompt = history.length
      ? 'Prior conversation as JSON (context only). Continue with the new user message below.\n' +
        JSON.stringify(history.map(({ role, text }) => ({ role, text }))) +
        '\n\nNew user message\n' +
        text
      : text;
    const changes = settings.parse(input.forwardedProps ?? {}).harnessOptions ?? {};
    if (!(await beforePrompt())) return;
    signal.throwIfAborted();
    if (existing && existing !== this.live.get(threadId)) throw new Error('The agent disconnected before sending.');
    requireAccess();
    const session = this.live.get(threadId) ?? this.connect(threadId, cwd, provider);
    if (session.cwd !== cwd) throw new Error('The original worktree is no longer available.');
    if (this.preview === session) this.preview = undefined;
    let unbound: string | undefined;
    try {
      const sessionId = await session.open(row.acpSessionId);
      if (!row.acpSessionId) unbound = sessionId;
    } catch (error) {
      if (this.live.get(threadId) === session) this.release(threadId);
      // Cancellation leaves the saved session eligible for another restore attempt.
      signal.throwIfAborted();
      if (row.acpSessionId) {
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
      if (
        cloud &&
        Object.entries(changes).some(
          ([id, value]) =>
            !session.options.some(
              (o) =>
                o.id === id &&
                ['model', 'thought_level'].includes(o.category ?? id) &&
                o.choices.some((c) => c.id === value),
            ),
        )
      )
        throw new ForbiddenException('Cloud cannot change agent permissions.');
      await session.configure(changes, signal);
      if (!(await beforePrompt())) return;
      signal.throwIfAborted();
      if (!history.length) await bind();
      signal.throwIfAborted();
      // Only dispatched prompts belong in durable history. Approval resumes keep this turn alive.
      const start = withInput({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent, input);
      requireAccess();
      await session.prompt(runId, prompt, send, start, unbound ? bind : undefined);
    } finally {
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
  ) {
    super({ agentId: 'pi', description: 'Local thread agent' });
  }

  override clone(): AcpRun {
    return new AcpRun(this.sessions, this.ready);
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
      void this.sessions.run(input, send, ready, controller.signal).catch((error: unknown) => {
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
