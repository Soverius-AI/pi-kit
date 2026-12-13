import { AsyncLocalStorage } from 'node:async_hooks';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BACKGROUND_CONTEXT, type Context, withAbortSignal, withCancel } from '@earendil-works/chord/context';
import {
  type Conversation,
  type ConversationId,
  createRegistry,
  type Harness as DurableHarness,
  Harness,
  ProviderDoc,
  type Submission,
  type SubmissionId,
  UsageDoc,
} from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import { type ProtectionBinding, ProtectionBindingSchema } from '../db/thread-protection.repository';
import { SandboxPackage, ThreadProtectionService } from '../pi/thread-protection.service';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite';
import type { Models } from '@earendil-works/pi-ai';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { DatabaseService } from '../db/database.service';
import { loadPi } from '../pi/load-pi';
import { createModelRuntime } from '../pi/model-runtime';
import { RunPolicyScope } from '../pi/run-policy';
import { type AgentTokens, type AgentQuestionDialog, type BgAgent, type PiDialogAnswer } from '@pi-kit/protocol';
import { AgentViews } from './agent-events';
import { AgentDoc, agentMessage, type AgentRecord, createAgentExtension } from './agent-extension';
import { AgentRunPolicies } from './agent-run-policies';
import type { AgentsHook } from '../pi/agent-tools';
import { BgAgentRunner } from './bg-agent-runner';
import { type AgentPermission, type AgentStatus, type BgAgentRow, BgAgentsRepository } from './bg-agents.repository';
import { openDurableStore, type OwnerLock, STORE_FILE, StoreOwnedError, takeOwnerLock } from './durable-storage';
import { crashLoop, Holds } from './process-job';
import type { AnsweredBy } from './questions';
import { AgentQuestions } from './agent-questions';
import { AgentDeliveries, type PendingDelivery } from './agent-deliveries';
import { REPORT_MESSAGE, type ReportMessage, THREAD_HOST, type ThreadHost } from './thread-host';

const ctx: Context = BACKGROUND_CONTEXT;

/** A tool call of an agent about to run, as the coordination lease takes it (the shape of `ToolStart`). */
export interface AgentToolStart {
  threadId: string;
  cwd: string;
  toolName: string;
  args: Record<string, unknown>;
}
/** What is told about an agent's work in its thread's folder: `started` is awaited before the agent gets the work. */
export interface AgentWorkWatch {
  started(agentId: string, threadId: string, folder: string): Promise<void>;
  ended(agentId: string): void;
}
/** The statuses of an agent that does no work: a stretch of its work ends with one of them. */
const STOPPED: ReadonlySet<AgentStatus> = new Set(['done', 'failed', 'stopped']);
/** How a run ended an agent, as its follower recorded it, and what the main agent is told when it did not report. */
interface AgentEnd {
  status: 'done' | 'failed';
  finishedAt: number;
  text: string;
}
/** pi-durable's ids are branded numbers; `bg_agents` keeps them as text. */
const conversationId = (id: string): ConversationId => Number(id) as ConversationId;
const submissionId = (id: string): SubmissionId => Number(id) as SubmissionId;

export interface SpawnInput {
  threadId: string;
  name: string;
  role: string;
  brief: string;
  permission?: AgentPermission;
  /** `provider/modelId` (the model id may have slashes of its own); absent: the host's default model. */
  model?: string;
}

/** Whether background agents run in this backend, and why not (`GET /api/health`). */
export interface BgAgentsState {
  enabled: boolean;
  reason?: string;
}

/**
 * The one durable host of the backend: a pi-durable `Harness` on `bg-agents.sqlite` behind the
 * owner lock, opened after the model runtime, resumed, closed on destroy. Owns the agent lifecycle, runner,
 * permissions and reports; AgentQuestions owns question transitions behind this facade.
 */
@Injectable()
export class BgAgentsService implements OnModuleInit, OnModuleDestroy, AgentsHook {
  private readonly logger = new Logger(BgAgentsService.name);
  private harness: DurableHarness | undefined;
  private lock: OwnerLock | undefined;
  private disabled: string | undefined = 'Background agents have not started yet.';
  /** Set by `onModuleInit`: a new `ModelRuntime` when the agent folder's `models.json` or `auth.json` changed since the last one. */
  private refreshModels: (() => Promise<void>) | undefined;
  /** The context window of `provider/modelId` from pi's model registry; undefined for a model pi does not know or the host's default. */
  private windowOf: ((model: string | null) => number | undefined) | undefined;
  private readonly changeListeners = new Set<(threadId: string) => void | Promise<void>>();
  readonly holds = new Holds();
  private readonly questions: AgentQuestions;
  /** What the agents tell their parents, kept until Pi took it (reports, questions, receipts, the end of a run). */
  private readonly deliveries: AgentDeliveries;
  /** Each agent's record, as last read or written (its counts, its worktree). */
  private readonly records = new Map<string, AgentRecord>();
  private readonly toolListeners = new Set<(start: AgentToolStart) => void | Promise<void>>();
  /** Told when an agent sets to work in its thread's folder and when it stops (the snapshots around its work); see `watchWork`. */
  private work: AgentWorkWatch | undefined;
  /** What `follow` does once a submission settles, by submission id, until it has recorded how the run ended. */
  private readonly following = new Map<string, Promise<void>>();
  private readonly stopping = new Map<string, Promise<void>>();
  private readonly cancelFollowers = new Set<() => void>();
  /** The sandboxed environments of agents, by agent id. */
  private readonly environments = new Map<string, Promise<ExecutionEnv>>();
  /** Sandboxed agents a restart interrupted: their commands cannot be reattached or replayed, so they can only be stopped. */
  private readonly protectionRecovery = new Set<string>();
  private readonly policies = new AgentRunPolicies();
  private models: Models | undefined;

  constructor(
    @Inject(CONFIG) private readonly config: Pick<BackendConfig, 'dataDir'>,
    private readonly database: DatabaseService,
    private readonly agents: BgAgentsRepository,
    @Inject(THREAD_HOST) private readonly threads: ThreadHost,
    private readonly runner: BgAgentRunner,
    private readonly protection: ThreadProtectionService,
  ) {
    this.protection.setAgentGuard(async (id) =>
      (await this.agents.byThread(id)).some((agent) => agent.status === 'active' || agent.status === 'blocked'),
    );
    this.deliveries = new AgentDeliveries(this.database, {
      gate: (threadId, work) => this.delivering(threadId, work),
      current: (delivery) => this.stillNews(delivery),
      send: (threadId, message) => this.deliver(threadId, message),
    });
    this.questions = new AgentQuestions(
      () => this.require(),
      this.agents,
      { post: (threadId, message, guard) => this.deliveries.post(threadId, message, guard) },
      async (id) => await this.changed(id),
    );
    this.runner.useActions({
      send: (id, text, mode, requestId) => this.send(id, text, mode, requestId),
      stop: (id) => this.stop(id),
    });
    this.runner.onLive = async (id) => await this.changed(id);
  }

  /** Told when the agents of a thread changed (a spawn, a status, what one does right now): the status channel pushes the list. */
  onChange(listener: (threadId: string) => void | Promise<void>): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  async onModuleInit(): Promise<void> {
    try {
      // The main sessions get a runtime each time they open; the Harness keeps one `Models`, so it is a proxy to the current runtime,
      // which is made again when the files it reads changed (a provider added in Settings, the e2e tests' fake model).
      const pi = await loadPi();
      const dir = pi.getAgentDir();
      const stampOf = (): string =>
        ['models.json', 'auth.json']
          .map((file) => {
            try {
              return statSync(join(dir, file)).mtimeMs;
            } catch {
              return 0;
            }
          })
          .join(':');
      let current = RunPolicyScope.scopeCredentials(await createModelRuntime(pi));
      let stamp = stampOf();
      this.refreshModels = async () => {
        if (stampOf() === stamp) return;
        current = RunPolicyScope.scopeCredentials(await createModelRuntime(pi));
        stamp = stampOf();
      };
      this.windowOf = (model) => {
        if (!model) return undefined;
        const slash = model.indexOf('/');
        return slash > 0 ? current.getModel(model.slice(0, slash), model.slice(slash + 1))?.contextWindow : undefined;
      };
      const models = new Proxy({} as Models, {
        get: (_target, key) => {
          const value = (current as unknown as Record<PropertyKey, unknown>)[key];
          return typeof value === 'function' ? value.bind(current) : value;
        },
      });
      await this.open(models);
    } catch (error) {
      this.disabled = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Background agents are off: ${this.disabled}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  state(): BgAgentsState {
    return this.harness ? { enabled: true } : { enabled: false, reason: this.disabled };
  }

  /**
   * Opens the store with `models` (pi-kit's `ModelRuntime`, which is a pi-ai `Models`): the lock first, then the Harness, then
   * every unfinished agent is held or followed again. The durable store uses asynchronous SQLite.
   */
  async open(models: Models): Promise<void> {
    if (this.harness) return;
    let lock: OwnerLock;
    try {
      lock = await takeOwnerLock(this.config.dataDir);
    } catch (error) {
      if (error instanceof StoreOwnedError)
        throw new Error(
          `Another backend${error.pid === undefined ? '' : ` (pid ${error.pid})`} owns the background agents of this data folder.`,
          { cause: error },
        );
      throw error;
    }
    try {
      const registry = createRegistry();
      registry.install(
        createAgentExtension({
          holds: this.holds,
          cleanup: {
            begin: async (id, intent) => await this.patch(id, { cleanup: intent }),
            end: async (id) => await this.patch(id, { cleanup: null }),
          },
          report: (id, reportId, text) => this.report(id, reportId, text),
          asked: (id, questionId) => this.questions.asked(id, questionId),
          askUser: (id, questionId, origin, text, choices, signal) =>
            this.questions.askUser(id, questionId, origin, text, choices, signal),
          allowAll: (id) => this.allowAll(id),
          toolStarting: (id, call) => this.toolStarting(id, call),
          beforeRequest: (id) => this.beforeRequest(id),
          sendFrom: (from, to, text, mode, requestId) => this.sendFrom(from, to, text, mode, requestId),
          listFor: (id) => this.listFor(id),
        }),
      );
      const storage = await SqliteStorage.open(await openDurableStore(join(this.config.dataDir, STORE_FILE)));
      this.models = models;
      const harness = await Harness.open(
        storage,
        {
          models: this.policies.models(models),
          registry,
          env: async ({ conversationId, read }, context) => {
            const agent = await read.snapshot(AgentDoc, conversationId, context);
            const cwd = agent?.worktree?.path ?? (agent?.threadId ? await this.folderOf(agent.threadId) : undefined);
            if (!cwd) return undefined;
            const binding = this.savedProtection(agent);
            if (binding.mode === 'bypass') return new NodeExecutionEnv({ cwd });
            return this.protectedEnvironment(String(conversationId), cwd, binding);
          },
          onReport: ({ kind, error }) =>
            this.logger.warn(`pi-durable reported ${kind}: ${error instanceof Error ? error.message : String(error)}`),
        },
        ctx,
      );
      this.harness = harness;
      this.lock = lock;
      this.disabled = undefined;
      void harness.closed.then((end) => {
        // A harness this service already let go of (a failed start, a reopen) does not turn off its successor.
        if (end.kind === 'failed' && this.harness === harness) {
          this.disabled = `The agents store failed: ${end.error instanceof Error ? end.error.message : String(end.error)}`;
          this.logger.error(this.disabled);
          this.harness = undefined;
        }
      });
      await this.recover(harness);
      harness.resume();
      // What the last process could not hand over goes out once its parent can take it; a parent still opening does not hold the start.
      void this.deliveries
        .start()
        .catch((error: unknown) => this.logger.warn(`Pending agent deliveries could not be read: ${String(error)}`));
      this.logger.log(`Background agents ready (store owner epoch ${lock.epoch}).`);
    } catch (error) {
      // Ownership is given up only with nothing left open behind it, so a retry takes the lock and recovers from the start.
      this.lock = lock;
      await this.close();
      this.disabled = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  async close(): Promise<void> {
    const harness = this.harness;
    this.harness = undefined;
    this.disabled = 'The backend is shutting down.';
    this.deliveries.stop();
    for (const cancel of this.cancelFollowers) cancel();
    await Promise.allSettled([...this.following.values()]);
    await this.runner
      .close()
      .catch((error: unknown) => this.logger.warn(`Closing agent followers failed: ${String(error)}`));
    if (harness)
      await harness
        .close(ctx)
        .catch((error: unknown) =>
          this.logger.warn(
            `Closing the agents store failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    const releases = await Promise.allSettled([...this.environments.keys()].map((id) => this.releaseProtection(id)));
    for (const result of releases)
      if (result.status === 'rejected') this.logger.warn(`An agent's sandbox did not stop: ${String(result.reason)}`);
    await this.lock?.release();
    this.lock = undefined;
  }

  available(): boolean {
    return !!this.harness;
  }

  /** Told before a tool of an agent runs: the coordination lease is taken. */
  onToolStart(listener: (start: AgentToolStart) => void | Promise<void>): () => void {
    this.toolListeners.add(listener);
    return () => this.toolListeners.delete(listener);
  }

  /**
   * Told when an agent is about to work in its thread's folder (awaited: the folder is snapshotted before the agent gets the work) and when it
   * stops (done, failed or stopped). An agent in a worktree of its own is not told about: what it changes comes back with the merge.
   */
  watchWork(work: AgentWorkWatch): void {
    this.work = work;
  }

  /**
   * Starts an agent for the thread: an ownerless conversation with the brief as its first input, in the thread's folder or,
   * `isolated`, in a worktree of its own; refused while the project is untrusted or has switched agents off.
   */
  async spawn(input: SpawnInput): Promise<BgAgentRow> {
    const start = () => this.startAgent(input);
    return this.threads.withAdmission?.(input.threadId, start) ?? start();
  }

  private async startAgent(input: SpawnInput): Promise<BgAgentRow> {
    const harness = this.require();
    const refused = await this.threads.allowed(input.threadId);
    if (refused) throw new Error(refused);
    await this.refreshModels?.();
    const slash = input.model?.indexOf('/') ?? -1;
    const [provider, modelId] =
      input.model && slash > 0 ? [input.model.slice(0, slash), input.model.slice(slash + 1)] : [];
    const active = RunPolicyScope.current();
    const policy = RunPolicyScope.restricts(active) ? RunPolicyScope.credentials(active) : undefined;
    const model = policy && provider && modelId ? this.models?.getModel(provider, modelId) : undefined;
    if (policy && model && this.models) {
      const local = RunPolicyScope.local(this.models, model);
      if (!RunPolicyScope.credential(policy, model.provider, local))
        throw new Error(RunPolicyScope.refusal(policy, local));
    }
    const permission = input.permission ?? 'read-only';
    const record: AgentRecord = {
      threadId: input.threadId,
      name: input.name,
      role: input.role,
      brief: input.brief,
      permission,
      worktree: null,
      turns: 0,
      protection: await this.protection.binding(input.threadId),
      ...(policy ? { restricted: true } : {}),
    };
    const conversation = await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: {
          cwd: await this.folderOf(input.threadId),
          ...(provider && modelId ? { model: { provider, modelId } } : {}),
        },
        init: async (tx, id) => {
          Object.assign(await tx.doc(AgentDoc, id), record);
        },
      },
      ctx,
    );
    const id = String(conversation.id);
    if (policy) this.policies.bind(id, await this.providerSession(id), policy);
    await this.agents.insert(
      {
        id,
        threadId: input.threadId,
        name: input.name,
        role: input.role,
        model: input.model ?? null,
        permission,
        brief: input.brief,
        submissionId: null,
        status: 'active',
        createdAt: Date.now(),
      },
      this.epoch,
    );
    this.records.set(id, record);
    if (permission === 'isolated')
      await this.writeRecord(id, { worktree: await this.threads.isolate(input.threadId, id, input.name) });
    if (record.protection?.mode === 'sandboxed') {
      const cwd = (await this.recordOf(id)).worktree?.path ?? (await this.folderOf(input.threadId));
      try {
        if (!cwd) throw new Error('The sandboxed agent has no folder to work in.');
        await this.protectedEnvironment(id, cwd, record.protection);
      } catch (error) {
        await this.stop(id);
        throw error;
      }
    }
    await this.settingToWork(id, input.threadId);
    const submission = await conversation.submit(
      { type: 'input', content: input.brief, requestId: `spawn:${id}` },
      ctx,
    );
    await this.patch(id, { submissionId: String(submission.id) });
    await this.attach(id);
    this.follow(id, submission);
    return (await this.agents.get(id)) as BgAgentRow;
  }

  /** More instructions for a running agent, through its inbox; `requestId` keeps a retried call from sending twice. */
  async send(id: string, text: string, mode: 'steer' | 'followUp', requestId: string): Promise<void> {
    return this.admit(id, () => this.sendInput(id, text, mode, requestId));
  }

  private async admit(id: string, work: () => Promise<void>): Promise<void> {
    const row = await this.agents.get(id);
    if (!row) throw new Error(`Agent ${id} does not exist.`);
    return this.threads.withAdmission?.(row.threadId, work) ?? work();
  }

  private async sendInput(id: string, text: string, mode: 'steer' | 'followUp', requestId: string): Promise<void> {
    this.assertNotHeld(id);
    const conversation = await this.require().conversation(conversationId(id), ctx);
    const row = await this.agents.get(id);
    if (!conversation || !row) throw new Error(`Agent ${id} does not exist.`);
    const policy = this.policies.of(id);
    if (!policy && (await this.recordOf(id).catch(() => undefined))?.restricted)
      throw new Error(AgentRunPolicies.ENDED);
    if (!policy && RunPolicyScope.restricts(RunPolicyScope.current())) throw new Error(AgentRunPolicies.OUTSIDE);
    if (row.status === 'stopped' || row.status === 'failed')
      throw new Error(`Agent ${id} is ${row.status}; start another.`);
    // A finished agent that gets more to do is at work again: followed into its log before the input lands, and active in the panel.
    if (!this.runner.liveOf(id)) await this.attach(id);
    if (row.status === 'done') {
      await this.settingToWork(id, row.threadId);
      // Deleted or stopped during the snapshot: it gets no more work.
      const now = (await this.agents.get(id))?.status;
      if (!now || now === 'stopped' || now === 'failed') throw new Error(`Agent ${id} was stopped or deleted.`);
    }
    const submission = await conversation.submit({ type: 'input', content: text, whenBusy: mode, requestId }, ctx);
    // Its old report answered the old task: cleared, so a follow-up that ends without one is told to the main agent too.
    if ((await this.agents.get(id))?.status === 'done')
      await this.patch(id, { status: 'active', finishedAt: null, report: null });
    this.follow(id, submission);
  }

  /** The agent's status once its run ends; cancelling the caller's wait leaves the agent running. */
  async wait(id: string, signal?: AbortSignal): Promise<AgentStatus> {
    signal?.throwIfAborted();
    const row = await this.agents.get(id);
    if (!row) throw new Error(`Agent ${id} does not exist.`);
    if (row.status !== 'active' || !row.submissionId) return row.status;
    const waiting = withCancel(signal ? withAbortSignal(signal, ctx) : ctx);
    try {
      const submission = await this.require().submission(submissionId(row.submissionId), waiting.context);
      await submission?.wait(waiting.context);
      await this.following.get(row.submissionId); // `follow` records the end once the wait settled, after commits of its own
      return (await this.agents.get(id))?.status ?? row.status;
    } finally {
      waiting.cancel();
    }
  }

  /** The agent's report goes to its thread as a custom message the main agent sees and the transcript attributes. */
  private async report(id: string, reportId: string, text: string): Promise<void> {
    const row = await this.agents.get(id);
    if (!row) throw new Error(`Agent ${id} does not exist.`);
    await this.patch(id, { report: text });
    // Kept until the parent takes it (after a refused deletion, a reopen, a restart), unless new work cleared the report meanwhile.
    await this.deliveries.post(
      row.threadId,
      {
        customType: REPORT_MESSAGE,
        content: `Report from agent "${row.name}": ${text}`,
        display: true,
        details: { agentId: id, name: row.name, ref: reportId, reportId },
      },
      { kind: 'report', text },
      this.sender(id),
    );
  }

  /** Hands over now what could not be handed over yet, instead of waiting for the next retry. */
  async retryDeliveries(): Promise<void> {
    await this.deliveries.flush();
  }

  /** `agent_reply`: the main agent's answer; refused for a user question. */
  async reply(id: string, questionId: string, text: string): Promise<void> {
    await this.questions.answer(id, questionId, 'main', text);
  }

  async forward(id: string, questionId: string, note?: string): Promise<void> {
    await this.questions.forward(id, questionId, note);
  }

  async answerInterrupt(interruptId: string, answer: PiDialogAnswer | 'cancelled'): Promise<boolean> {
    return this.questions.answerInterrupt(interruptId, answer);
  }

  async answer(id: string, questionId: string, by: AnsweredBy, text: string | null): Promise<void> {
    await this.questions.answer(id, questionId, by, text);
  }

  /** "Allow all" on a blocked action: the agent is `edit` from now on, in its record (what the hook reads) and its row (what the panel shows). */
  private async allowAll(id: string): Promise<void> {
    const row = await this.agents.get(id);
    if (!row || row.permission !== 'read-only') return;
    await this.writeRecord(id, { permission: 'edit' });
    await this.patch(id, { permission: 'edit' });
    this.logger.log(`Agent ${id} (${row.name}) may edit from now on: the user allowed all.`);
    await this.changed(id, row.threadId);
  }

  private async toolStarting(id: string, call: { name: string; arguments: unknown }): Promise<void> {
    const row = await this.agents.get(id);
    const cwd = this.records.get(id)?.worktree?.path ?? (row ? await this.folderOf(row.threadId) : undefined);
    if (!row || !cwd) return;
    for (const listener of [...this.toolListeners])
      await listener({
        threadId: row.threadId,
        cwd,
        toolName: call.name,
        args: (call.arguments ?? {}) as Record<string, unknown>,
      });
  }

  /** Records the turn count and refreshes spend before a model request; returns the skill context a run policy requires. */
  private async beforeRequest(id: string): Promise<string | undefined> {
    const row = await this.agents.get(id);
    const record = await this.recordOf(id);
    if (!row) return;
    const skillContext = await this.threads.requiredSkillContext?.(row.threadId);
    await this.refreshUsage(id);
    await this.writeRecord(id, { turns: record.turns + 1 });
    return skillContext;
  }

  /** `agent_send` between agents: the same thread only, shown to the recipient as a message from the sender. */
  private async sendFrom(
    fromId: string,
    toId: string,
    text: string,
    mode: 'steer' | 'followUp',
    requestId: string,
  ): Promise<void> {
    const from = await this.agents.get(fromId);
    const to = await this.agents.get(toId);
    if (!from || !to || to.threadId !== from.threadId)
      throw new Error(`There is no agent ${toId} in your thread (agent_list names them).`);
    await this.recordOf(fromId);
    await this.policies.scope(fromId, () =>
      this.send(toId, agentMessage({ id: fromId, name: from.name }, text), mode, requestId),
    );
  }

  private async listFor(id: string): Promise<{ agentId: string; name: string; role: string; status: string }[]> {
    const row = await this.agents.get(id);
    return row
      ? (await this.agents.byThread(row.threadId))
          .filter((other) => other.id !== id)
          .map((other) => ({ agentId: other.id, name: other.name, role: other.role, status: other.status }))
      : [];
  }

  private async recordOf(id: string): Promise<AgentRecord> {
    const cached = this.records.get(id);
    if (cached) return cached;
    const doc = await this.require().snapshot(AgentDoc, conversationId(id), ctx);
    if (!doc) throw new Error(`Agent ${id} has no record.`);
    this.records.set(id, doc);
    return doc;
  }

  /** The worktree an isolated agent leaves behind; throws while its record cannot be read (the store is off or refuses), so the row stays. */
  private async worktreeOf(row: BgAgentRow): Promise<AgentRecord['worktree']> {
    const cached = this.records.get(row.id);
    if (cached || row.permission !== 'isolated') return cached?.worktree ?? null;
    if (!this.harness)
      throw new Error(
        `The background agent store is unavailable: the worktree of agent ${row.id} is removed when it opens.`,
      );
    return (await this.recordOf(row.id)).worktree;
  }

  private async writeRecord(id: string, patch: Partial<AgentRecord>): Promise<void> {
    await this.require().commit(async (tx) => {
      Object.assign(await tx.doc(AgentDoc, conversationId(id)), patch);
    }, ctx);
    this.records.set(id, { ...(await this.recordOf(id)), ...patch } as AgentRecord);
  }

  /** The user-facing dialogs published by the thread status channel. */
  async userQuestions(threadId: string): Promise<AgentQuestionDialog[]> {
    return this.questions.userQuestions(threadId);
  }

  /**
   * A thread on its way out: its running and held agents stop, while their rows, transcripts and worktrees stay until the deletion
   * commits (`deleteThread`). Refused, before anything stops, while the store that runs them is unavailable.
   */
  async stopThread(threadId: string): Promise<void> {
    const running = (await this.agents.byThread(threadId)).filter(
      (row) => row.status === 'active' || row.status === 'blocked',
    );
    // A row never submitted runs nowhere: without the store it has nothing to stop.
    if (!this.harness && running.some((row) => row.submissionId))
      throw new Error('The background agent store is unavailable. Retry deletion when it is open.');
    if (this.harness) for (const row of running) await this.stop(row.id);
  }

  /**
   * A deleted thread takes its agents along: stopped, and gone from the index (their durable conversations stay in the store). An agent
   * that cannot go yet keeps its row and fails the call, after the others went, so the thread's cleanup is retried.
   */
  async deleteThread(threadId: string): Promise<void> {
    let failure: unknown;
    for (const row of await this.agents.byThread(threadId)) {
      try {
        await this.deleteAgent(row.id);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }

  /**
   * Stops the agent if it runs and forgets it: its row, its transcript log (`pi-bg`'s rows); its durable conversation stays in the store.
   * An isolated agent's worktree goes first: the row is its only reference, so it stays while the worktree cannot be read or removed.
   */
  async deleteAgent(id: string): Promise<void> {
    const row = await this.agents.get(id);
    if (!row) return;
    if (row.status === 'active' || row.status === 'blocked') {
      if (!this.harness && row.submissionId)
        throw new Error('The background agent store is unavailable. Retry deletion when it is open.');
      if (this.harness) await this.stop(id);
    }
    const worktree = await this.worktreeOf(row);
    if (worktree) await this.threads.discard(worktree);
    await this.runner.forget(id);
    await this.deliveries.forget(id);
    this.environments.delete(id);
    await this.protection.forget(`agent:${id}`);
    this.protectionRecovery.delete(id);
    this.policies.forget(id);
    await this.agents.remove(id);
    this.records.delete(id);
    await this.changed(id, row.threadId);
  }

  /** The row as the API shows it, with what the agent does right now. */
  toAgent(row: BgAgentRow): BgAgent {
    const { id, threadId, name, role, model, permission, brief, status, createdAt, finishedAt, cost, report } = row;
    const live = this.runner.liveOf(id);
    const question = status === 'active' || status === 'blocked' ? this.questions.current(id) : null;
    const record = this.records.get(id);
    return {
      id,
      threadId,
      name,
      role,
      model,
      permission,
      brief,
      status,
      createdAt,
      finishedAt,
      cost,
      report,
      blocked: this.holds.reasonOf(row.id) ?? null,
      activity: live?.activity ?? 'idle',
      tool: live?.tool ?? null,
      question,
      answered: this.questions.lastAnswer(id),
      turns: record?.turns ?? 0,
      worktree: record?.worktree?.path ?? null,
      liveSyncs: this.runner.liveSyncsOf(id),
      tokens: record?.tokens ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      context:
        live && live.contextTokens !== null && (status === 'active' || status === 'blocked')
          ? { tokens: live.contextTokens, window: this.windowOf?.(model) ?? null }
          : null,
    };
  }

  /** Aborts the agent's work, background tasks included; its row stays for History. */
  async stop(id: string): Promise<void> {
    const pending = this.stopping.get(id);
    if (pending) return pending;
    const stop = this.abortAgent(id).finally(() => this.stopping.delete(id));
    this.stopping.set(id, stop);
    return stop;
  }

  private async abortAgent(id: string): Promise<void> {
    const conversation = await this.require().conversation(conversationId(id), ctx);
    // Keep the child recoverable until the durable scheduler has actually stopped it.
    await conversation?.abort(ctx, { background: true });
    await this.patch(id, { status: 'stopped', finishedAt: Date.now(), cost: await this.refreshUsage(id) });
    this.holds.release(id);
    await this.releaseProtection(id);
    this.protectionRecovery.delete(id);
    this.policies.forget(id);
  }

  /** Reads the records of a thread's agents that are not cached yet (finished ones after a restart), so `toAgent` has their turns and tokens. */
  async warm(threadId: string): Promise<void> {
    for (const row of await this.agents.byThread(threadId)) {
      if (this.records.has(row.id) || !this.harness) continue;
      try {
        await this.recordOf(row.id);
      } catch {
        /* a record that cannot be read shows zeros */
      }
    }
  }

  async list(threadId: string): Promise<BgAgentRow[]> {
    return await this.agents.byThread(threadId);
  }

  async get(id: string): Promise<BgAgentRow | undefined> {
    return await this.agents.get(id);
  }

  /** The user says the processes of the interrupted command are gone (or may be): the agent goes on. */
  async discardCleanup(id: string): Promise<void> {
    return this.admit(id, async () => {
      this.assertNotHeld(id);
      await this.patch(id, { cleanup: null, status: 'active' });
      this.holds.release(id);
    });
  }

  /** The user lets an agent go on after the crash-loop limit paused it. */
  async resumeAgent(id: string): Promise<void> {
    return this.admit(id, async () => {
      this.assertNotHeld(id);
      await this.patch(id, { failures: [], status: 'active' });
      this.holds.release(id);
    });
  }

  // ---- internals

  /** The mode the agent started with; a record from before protection existed ran in Bypass. */
  private savedProtection(record: AgentRecord | undefined): ProtectionBinding {
    if (!record) throw new Error('The agent’s record is unavailable.');
    if (record.protection === undefined) return ThreadProtectionService.BYPASS;
    const parsed = ProtectionBindingSchema.safeParse(record.protection);
    if (!parsed.success) throw new Error('The agent’s protection record is unreadable; it does not run on the host.');
    return parsed.data;
  }

  private assertNotHeld(id: string): void {
    if (this.policies.lost(id)) throw new Error(AgentRunPolicies.ENDED);
    if (this.protectionRecovery.has(id))
      throw new Error(
        'A restart interrupted this sandboxed agent and its work cannot be replayed. Stop it and start a new one.',
      );
  }

  private protectedEnvironment(id: string, cwd: string, binding: ProtectionBinding): Promise<ExecutionEnv> {
    let owned = this.environments.get(id);
    if (!owned) {
      owned = (async () => {
        this.assertNotHeld(id);
        const client = await this.protection.owner(`agent:${id}`, cwd, binding);
        const { DurableSandbox } = await SandboxPackage.load('durable');
        return DurableSandbox.environment(client, {
          cwd,
          namespaceId: 'node:local',
          release: () => this.releaseProtection(id),
        });
      })();
      this.environments.set(id, owned);
    }
    return owned;
  }

  private async releaseProtection(id: string): Promise<void> {
    this.environments.delete(id);
    await this.protection.release(`agent:${id}`);
  }

  private async deliver(threadId: string, message: ReportMessage) {
    return this.policies.scope(message.details.agentId, () => this.threads.deliver(threadId, message));
  }

  /** `deliver` under the run policy the agent has now, kept for a delivery that runs later (after a stop forgot the policy). */
  private sender(agentId: string): ThreadHost['deliver'] {
    try {
      return this.policies.scope(agentId, () =>
        AsyncLocalStorage.bind((threadId: string, message: ReportMessage) => this.threads.deliver(threadId, message)),
      );
    } catch (error) {
      return async () => {
        throw error;
      };
    }
  }

  /**
   * Work that reaches the main session, behind the thread's delivery gate: run now (a deletion waits for it), or kept while a deletion
   * holds the thread and run in the context it was handed over in if the deletion is refused. Never waits for the deletion itself.
   */
  private async delivering(threadId: string, work: () => Promise<void>): Promise<void> {
    if (this.threads.withDelivery) return await this.threads.withDelivery(threadId, work);
    return await (this.threads.withAdmission?.(threadId, work) ?? work());
  }

  /** Whether a kept message is still news when it goes out (later: after a refused deletion, a reopen, a restart). */
  private async stillNews({ message, guard }: PendingDelivery): Promise<boolean> {
    const id = message.details.agentId;
    // Recovery visits unfinished children only. A completed child can also
    // have a pending report, but its run credentials never survive a restart.
    if (this.policies.lost(id) || (!this.policies.of(id) && (await this.recordOf(id)).restricted)) return false;
    if (!guard) return true;
    if (guard.kind === 'question') return this.questions.stillAsked(id, guard.questionId);
    const row = await this.agents.get(id);
    if (!row) return false;
    if (guard.kind === 'report') return row.report === guard.text;
    // Stopped, given more work or deleted since: the end is not news any more; nor is a done run that reported after all.
    return (
      row.status === guard.status &&
      row.finishedAt === guard.finishedAt &&
      !(guard.status === 'done' && row.report != null)
    );
  }

  private async providerSession(id: string): Promise<string> {
    const harness = this.require();
    const saved = await harness.snapshot(ProviderDoc, conversationId(id), ctx);
    if (saved) return saved.sessionId;
    let session = '';
    await harness.commit(async (tx) => {
      session = (await tx.doc(ProviderDoc, conversationId(id))).sessionId;
    }, ctx);
    return session;
  }

  private get epoch(): number {
    return this.lock?.epoch ?? 0;
  }

  private require(): DurableHarness {
    if (!this.harness) throw new Error(this.disabled ?? 'Background agents are off.');
    return this.harness;
  }

  /** The agent gets work in its thread's folder: the watcher snapshots the folder first. */
  private async settingToWork(id: string, threadId: string): Promise<void> {
    const folder = await this.folderOf(threadId);
    if (!this.work || !folder || (await this.recordOf(id)).worktree) return;
    await this.work
      .started(id, threadId, folder)
      .catch((error: unknown) =>
        this.logger.warn(
          `The snapshot before agent ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  private async patch(id: string, patch: Parameters<BgAgentsRepository['update']>[2]): Promise<void> {
    const was = (await this.agents.get(id))?.status;
    if (!(await this.agents.update(id, this.epoch, patch)))
      this.logger.warn(`A newer backend owns agent ${id}; this write was dropped.`);
    if (
      patch.status !== undefined ||
      patch.report !== undefined ||
      patch.cost !== undefined ||
      patch.permission !== undefined
    )
      await this.changed(id);
    if (patch.status && STOPPED.has(patch.status) && was && !STOPPED.has(was)) this.work?.ended(id);
  }

  private async changed(id: string, threadId?: string): Promise<void> {
    threadId ??= (await this.agents.get(id))?.threadId;
    if (!threadId) return;
    for (const listener of [...this.changeListeners]) {
      try {
        await listener(threadId);
      } catch (error) {
        this.logger.debug(`An agents listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** The agent's transcript, followed into the log for the `pi-bg` agent. */
  private async attach(id: string): Promise<void> {
    if (!this.harness) return;
    try {
      const conversation = await this.harness.conversation(conversationId(id), ctx);
      if (!conversation) throw new Error('Its conversation does not exist.');
      await this.runner.attach(id, await AgentViews.open(conversation, this.harness, ctx));
    } catch (error) {
      this.logger.warn(`Could not follow agent ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async folderOf(threadId: string): Promise<string | undefined> {
    try {
      return await this.threads.cwdOf(threadId);
    } catch {
      return undefined;
    }
  }

  /** What a start does with the agents the last process left: hold what must wait, follow the rest. */
  private async recover(harness: DurableHarness): Promise<void> {
    const now = Date.now();
    // The durable scheduler can run pending tasks independently of our followers.
    // Cancel detached conversations before starting it or waiting on any submission.
    const detached = await this.agents.unfinished('unavailable');
    for (const row of detached) this.holds.hold(row.id, 'cleanup');
    for (const row of detached) await this.stop(row.id);
    for (const row of await this.agents.unfinished()) {
      const sandboxed = await this.recordOf(row.id)
        .then((record) => this.savedProtection(record).mode === 'sandboxed')
        .catch(() => true);
      const restricted = await this.recordOf(row.id)
        .then((record) => !!record.restricted)
        .catch(() => true);
      if (restricted) this.policies.end(row.id, await this.providerSession(row.id).catch(() => ''));
      if (restricted && !sandboxed) {
        this.holds.hold(row.id, 'cleanup');
        await this.patch(row.id, { status: 'blocked' });
        this.logger.warn(`Agent ${row.id} held after the restart: its run policy ended, it can only be stopped.`);
      } else if (sandboxed) {
        this.protectionRecovery.add(row.id);
        this.holds.hold(row.id, 'cleanup');
        await this.patch(row.id, { status: 'blocked' });
        this.logger.warn(`Sandboxed agent ${row.id} held after the restart: it can only be stopped.`);
      } else if (row.cleanup) {
        this.holds.hold(row.id, 'cleanup');
        await this.patch(row.id, { status: 'blocked' });
        this.logger.warn(
          `Agent ${row.name} (${row.id}) is held: its command "${row.cleanup.command}" may still run from before the restart.`,
        );
      } else {
        const loop = crashLoop(row.failures, now);
        if (loop.looping) {
          this.holds.hold(row.id, 'crash-loop');
          await this.patch(row.id, { failures: loop.failures, status: 'blocked' });
          this.logger.warn(
            `Agent ${row.name} (${row.id}) is held: it was interrupted ${loop.failures.length} times in ten minutes.`,
          );
        } else {
          await this.patch(row.id, { failures: loop.failures, status: 'active' });
        }
      }
      void this.attach(row.id).then(() => this.followAgain(row, harness));
      void this.recordOf(row.id).catch(() => undefined);
      void this.questions
        .recover(row.id)
        .catch((error: unknown) =>
          this.logger.warn(
            `The questions of agent ${row.id} could not be recovered: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
  }

  /** Follows a recovered agent again, unless the start that recovered it failed and closed its harness meanwhile. */
  private async followAgain(row: BgAgentRow, harness: DurableHarness): Promise<void> {
    if (!row.submissionId || this.harness !== harness) return;
    const submission = await harness.submission(submissionId(row.submissionId), ctx).catch(() => undefined);
    if (submission && this.harness === harness) this.follow(row.id, submission);
  }

  /**
   * Records how the agent's run ends: done, or failed (which counts toward the crash-loop limit). A failed run, and a done one that
   * never called `report`, is told to the main agent, which waits for a report and does not poll; a stopped one is not (someone chose it).
   */
  private follow(id: string, submission: Submission): void {
    const key = String(submission.id);
    const waiting = withCancel(ctx);
    this.cancelFollowers.add(waiting.cancel);
    const following = submission
      .wait(waiting.context)
      .then(async (settled) => {
        const row = await this.agents.get(id);
        if (!row || row.status === 'stopped' || this.stopping.has(id)) return;
        const send = this.sender(id);
        // Recorded before anything is told, so the child never stays active behind its parent's deletion; the outbox keeps the news.
        const end = await this.recordEnd(id, row, settled);
        if (end) await this.ended(id, row.threadId, String(submission.id), end, send);
      })
      .catch((error: unknown) =>
        this.logger.debug(`Following agent ${id} ended: ${error instanceof Error ? error.message : String(error)}`),
      )
      .finally(() => {
        waiting.cancel();
        this.cancelFollowers.delete(waiting.cancel);
        if (this.following.get(key) === following) this.following.delete(key);
      });
    this.following.set(key, following);
  }

  /**
   * The synthetic report of a run that ended without one (or failed). Its ref is the submission's, so a second follower of the same
   * submission posts the same message, which the outbox sends once; it goes out only while the end it tells is still the agent's.
   */
  private async ended(
    id: string,
    threadId: string,
    submission: string,
    end: AgentEnd,
    send: ThreadHost['deliver'],
  ): Promise<void> {
    const row = await this.agents.get(id);
    if (!row) return;
    await this.deliveries.post(
      threadId,
      {
        customType: REPORT_MESSAGE,
        content: end.text,
        display: true,
        details: { agentId: id, name: row.name, ref: `end:${submission}` },
      },
      { kind: 'end', status: end.status, finishedAt: end.finishedAt },
      send,
    );
  }

  /** How the run ended, on the row; undefined when it did not end the agent (more input follows, or a stop came first). */
  private async recordEnd(
    id: string,
    row: BgAgentRow,
    settled: Awaited<ReturnType<Submission['wait']>>,
  ): Promise<AgentEnd | undefined> {
    if (settled.status === 'done' && !(await this.inboxEmpty(id))) return undefined; // another input follows: the agent goes on
    const cost = await this.refreshUsage(id);
    const now = await this.agents.get(id);
    if (!now || now.status === 'stopped' || this.stopping.has(id)) return undefined;
    const finishedAt = Date.now();
    if (settled.status === 'done') {
      await this.patch(id, { status: 'done', finishedAt, cost });
      await this.runner.detach(id);
      return { status: 'done', finishedAt, text: `Agent "${row.name}" ended without a report.` };
    }
    const reason = typeof settled.detail === 'string' ? settled.detail : (settled.reason ?? null);
    await this.patch(id, {
      status: 'failed',
      finishedAt,
      cost,
      failures: [...row.failures, finishedAt],
      report: reason,
    });
    return { status: 'failed', finishedAt, text: `Agent "${row.name}" failed: ${reason ?? 'no reason given'}` };
  }

  /** Whether nothing waits in the agent's inbox: a settled input with a queued follow-up is not the end of the agent. */
  private async inboxEmpty(id: string): Promise<boolean> {
    try {
      const inspection = await this.require().inspect(ctx);
      return !inspection.submissions.some(
        (s) => String(s.conversationId) === id && (s.status === 'queued' || s.status === 'placed'),
      );
    } catch {
      return true;
    }
  }

  /** The agent's spend and tokens so far, summed over its models (the conversation's own usage ledger). */
  private async usageOf(id: string): Promise<{ cost: number; tokens: AgentTokens }> {
    const tokens: AgentTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    try {
      const usage = await this.require().snapshot(UsageDoc, conversationId(id), ctx);
      let cost = 0;
      for (const u of Object.values(usage?.models ?? {})) {
        cost += u.cost?.total ?? 0;
        tokens.input += u.input ?? 0;
        tokens.output += u.output ?? 0;
        tokens.cacheRead += u.cacheRead ?? 0;
        tokens.cacheWrite += u.cacheWrite ?? 0;
      }
      return { cost, tokens };
    } catch {
      return { cost: 0, tokens };
    }
  }

  /** Writes the agent's tokens to its record and its cost to its row, so the panel shows live numbers. */
  private async refreshUsage(id: string): Promise<number> {
    const { cost, tokens } = await this.usageOf(id);
    try {
      await this.writeRecord(id, { tokens });
    } catch {
      /* a finished conversation may refuse the write; the row's cost still lands */
    }
    if (await this.agents.get(id)) await this.patch(id, { cost });
    return cost;
  }

  /** For specs: the conversation of an agent. */
  async conversationOf(id: string): Promise<Conversation | undefined> {
    return this.require().conversation(conversationId(id), ctx);
  }
}
