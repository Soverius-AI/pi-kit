import { join, resolve } from 'node:path';
import type { ToolGate } from './tool-gate';
import type { RoomToolsHook } from './room-tools';
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { PendingDialog, PiSessionEntry, PiUiEvent } from '@pi-kit/pi-adapter';
import {
  type CompleteResponse,
  type ComposerRegistration,
  type Cycle,
  REVIEW_ENTRY_TYPE,
  type QueueSnapshot,
  type QueueTarget,
  type ModelList,
  type PiDialogAnswer,
  type PiDialogRequest,
  type ReviewBatch,
  type SessionContext,
  type SessionStats,
  SKILLS_ENTRY_TYPE,
  type SkillsEntry,
} from '@pi-kit/protocol';
// Type-only: the runtime import goes through `loadPi()`.
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import type { ChipResources } from '../agui/chip-expansion';
import type { CoordinationHook } from './coordination-extension';
import type { AgentsHook } from './agent-tools';
import type { BrowserHook } from './browser-extension';
import { loadPi } from './load-pi';
import { type ModelCatalog, ModelCatalogs } from './model-catalog';
import { PiPluginService } from './pi-plugin.service';
import { discoverSessionCommands, type PiDiscoveredCommand, sessionChipResources } from './session-resources';
import { SessionLifecycle, type OpenTarget, type OpenThread, type PiThreadInfo } from './session-lifecycle';
import { type RunCredentials, type RunPolicy, RunPolicyScope, type RunPolicySource } from './run-policy';
import { SessionModels, type SessionModelChange } from './session-models';
import type { PiImage } from './session-queue';
import type { McpCommandOptions, McpCommandResult } from './session-mcp';
import { type ScanResult, SessionIndex } from './session-index';
import * as files from './session-files';
import type { ImportedMessage, NewPiSession, PiSessionContents, PiTreeSource } from './session-files';
import { applyThreadCompaction } from './session-compaction';
import { contextShare, proseQuestion, sessionContext, sessionStats } from './session-stats';
import { type SkillUse, skillsUsedBy } from './skill-use';
import { TrustService } from './trust.service';
import type { DialogAnswer } from './ui-bridge';
import type { SessionUiHooks } from './session-ui';
import { ThreadProtectionService } from './thread-protection.service';

export { loadPi };
export type { PiThreadInfo } from './session-lifecycle';
export type { PiDiscoveredCommand } from './session-resources';
export type { NewPiSession, PiSessionContents, PiTreeSource } from './session-files';
export { QueueStaleError, type PiImage } from './session-queue';
export { mcpCallToolResult, type McpMessage } from './session-mcp';

/** A dialog the person answered: what pi asked and what they said. */
export interface DialogAnswered {
  request: PiDialogRequest;
  answer: DialogAnswer;
}
/** An event delivered by `session.subscribe()`. */
export type PiSessionEvent = AgentSessionEvent;

export interface BashRun {
  output: string;
  exitCode: number | undefined;
  cancelled: boolean;
  truncated: boolean;
}

/** The ids of the `custom` entries written for a prompt; pi never sends such entries to the model and the CLI's export keeps them. */
export interface PromptEntries {
  review?: string;
  skills?: string;
}

export interface PromptOptions {
  images?: PiImage[];
  /** The review batch the prompt carries as text. */
  review?: ReviewBatch;
  /** The chips and the sentence the person typed, because the user message holds the expanded instructions. */
  skills?: SkillsEntry;
  /**
   * Called when pi took the prompt, never for one it refused. `review` and `skills` are recorded only if the prompt starts a turn: one an
   * extension handled, or that was queued into a turn, has no user message right after them.
   */
  onAccepted?: (entries: PromptEntries) => void;
}

export interface PiNavigateResult {
  editorText?: string;
  cancelled: boolean;
  leafId: string | null;
  summaryId?: string;
}

/** A tool call that is about to run, announced before pi executes it (`tool_execution_start`). */
export interface ToolStart {
  threadId: string;
  cwd: string;
  toolName: string;
  args: Record<string, unknown>;
}

const logger = new Logger('PiSessionService');

/** Callbacks of other services: one that throws is logged and does not stop the rest. */
class Listeners<Args extends unknown[]> {
  private readonly all = new Set<(...args: Args) => void | Promise<void>>();

  constructor(private readonly what: string) {}

  get size(): number {
    return this.all.size;
  }

  add(listener: (...args: Args) => void | Promise<void>): () => void {
    this.all.add(listener);
    return () => this.all.delete(listener);
  }

  emit(...args: Args): void {
    for (const listener of [...this.all]) {
      try {
        const pending = listener(...args);
        if (pending)
          void pending.catch((error: unknown) => {
            logger.warn(`A ${this.what} listener failed: ${error instanceof Error ? error.message : String(error)}`);
          });
      } catch (error) {
        logger.warn(`A ${this.what} listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  async emitAsync(...args: Args): Promise<void> {
    await Promise.all(
      [...this.all].map(async (listener) => {
        try {
          await listener(...args);
        } catch (error) {
          logger.warn(`A ${this.what} listener failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
  }
}

/**
 * All pi access goes through here: one `AgentSession` per open thread, created like the
 * CLI creates its own, with the MCP, codemode and tool-search extensions added so the tool set
 * matches `pi`. `prompt()` resolves when the run (including retries) has finished; stream progress
 * through `subscribe()`.
 */
@Injectable()
export class PiSessionService implements OnModuleDestroy {
  private readonly lifecycle: SessionLifecycle;
  private policySource?: RunPolicySource;
  private readonly sessionModels: SessionModels;
  private index: SessionIndex | undefined;
  private coordination: CoordinationHook | undefined;
  private browser: BrowserHook | undefined;
  private agents: AgentsHook | undefined;
  private readonly treeChanged = new Listeners<[threadId: string]>('tree');
  private readonly turnStarted = new Listeners<[threadId: string]>('turn');
  private readonly toolStart = new Listeners<[start: ToolStart]>('tool start');
  private readonly dialogsChanged = new Listeners<[threadId: string]>('dialogs');
  private readonly dialogAnswered = new Listeners<[threadId: string, answer: DialogAnswered]>('dialog answer');
  private readonly unattachedUi = new Listeners<[threadId: string, event: PiUiEvent]>('unattached UI');
  private readonly skillsUsed = new Listeners<[threadId: string, uses: SkillUse[]]>('skill use');
  /** How often each thread was aborted, so a prompt still on its way to pi sees that it was stopped. */
  private readonly stops = new WeakMap<OpenThread, number>();

  private toolGate?: ToolGate;
  private roomTools: RoomToolsHook | undefined;

  constructor(
    trust: TrustService,
    private readonly plugins: PiPluginService,
    @Inject(ModelCatalogs) catalog: ModelCatalog,
    private readonly protection: ThreadProtectionService,
  ) {
    this.sessionModels = new SessionModels(catalog);
    this.lifecycle = new SessionLifecycle(
      trust,
      plugins,
      {
        coordination: () => this.coordination,
        browser: () => this.browser,
        agents: () => this.agents,
        ui: (id, cwd) => this.uiHooks(id, cwd),
        opened: (thread) => this.followTurns(thread),
        gate: () => this.toolGate,
        room: () => this.roomTools,
      },
      protection,
    );
  }

  /** The backend's answers for the coordination extension every session carries; sessions read it when they run, so it may arrive after they open. */
  setCoordination(hook: CoordinationHook | undefined): void {
    this.coordination = hook;
  }

  bindToolGate(gate: ToolGate): void {
    if (this.toolGate && this.toolGate !== gate) throw new Error('A tool gate is already bound.');
    this.toolGate = gate;
  }

  setRoomTools(hook: RoomToolsHook | undefined): void {
    this.roomTools = hook;
  }

  setBrowser(hook: BrowserHook | undefined): void {
    this.browser = hook;
  }

  /** The backend's answers for the `agent_*` tools every session carries; sessions read it when they run. */
  setAgents(hook: AgentsHook | undefined): void {
    this.agents = hook;
  }

  /** The user's answer to a background agent's question, arriving as an AG-UI resume; false if the id is not an agent's question. */
  answerAgentQuestion(interruptId: string, answer: PiDialogAnswer | 'cancelled'): Promise<boolean> {
    return this.agents?.answerInterrupt(interruptId, answer) ?? Promise.resolve(false);
  }

  /**
   * A message an extension would send with `pi.sendMessage` (a background agent's report, a question, the receipt of an answer): pi shows it when
   * `display` is set and sends it to the model. While the thread streams it is queued as a steer; idle, `triggerTurn` starts a turn (which
   * the runner follows).
   */
  async sendCustomMessage(
    threadId: string,
    message: { customType: string; content: string; display: boolean; details?: unknown },
    options: { triggerTurn?: boolean; deliverAs?: 'steer' | 'followUp' } = {},
  ): Promise<void> {
    const { session } = this.lifecycle.get(threadId);
    if (!options.triggerTurn || session.isStreaming) {
      await session.sendCustomMessage(message, options);
      return;
    }
    let skillContext: string | undefined;
    try {
      skillContext = await this.requiredSkillContext(threadId);
    } catch (error) {
      await session.sendCustomMessage(message, { ...options, triggerTurn: false });
      throw error;
    }
    const active = RunPolicyScope.current();
    const send = () => session.sendCustomMessage(message, options);
    await (skillContext || active
      ? RunPolicyScope.run({ ...RunPolicyScope.credentials(active ?? { keys: {} }), skillContext }, send)
      : send());
  }

  /**
   * Opens the thread's session, or returns the already open one. The thread id is the pi session id
   * an existing `sessionPath` is opened as it is, so the next prompt appends to the same
   * file; otherwise a new persisted session with that id is created in `cwd`, named `title` if given.
   */
  async open(threadId: string, target: OpenTarget): Promise<PiThreadInfo> {
    const thread = await this.lifecycle.ensure(threadId, target);
    const { info, session } = thread;
    const active = RunPolicyScope.current();
    const policy = active?.adoptDefaultModel && RunPolicyScope.restricts(active) ? active : undefined;
    if (policy && !(session.model && RunPolicyScope.permits(policy, session.modelRuntime, session.model))) {
      const provider = session.settingsManager.getDefaultProvider();
      const id = session.settingsManager.getDefaultModel();
      const model = provider && id ? session.modelRuntime.getModel(provider, id) : undefined;
      if (model && RunPolicyScope.permits(policy, session.modelRuntime, model)) {
        await session.setModel(model);
        info.model = { provider: model.provider, modelId: model.id };
        info.thinkingLevel = session.thinkingLevel;
      }
    }
    applyThreadCompaction(thread);
    return info;
  }

  /** Isolated completion. Only a per-question grant can supply the two workspace readers. */
  async sideQuestion(
    threadId: string,
    question: string,
    side = '',
    files = '',
    read?: (name: string, value: string) => Promise<string>,
  ) {
    const policy = await this.admitRun(threadId);
    const { session } = this.lifecycle.get(threadId);
    const { model, modelRuntime } = session;
    if (!model) throw new Error('Choose a model first.');
    const refusal = policy && this.runRefusal(threadId, policy);
    if (refusal) throw new Error(refusal);
    const history = session.messages
      .slice(-80)
      .map((m) => {
        if (!('content' in m)) return '';
        const text =
          typeof m.content === 'string'
            ? m.content
            : m.content
                .filter((p) => p.type === 'text')
                .map((p) => p.text)
                .join(' ');
        return text ? m.role + ': ' + text : '';
      })
      .join('\n');
    const total = Math.min(48000, model.contextWindow * 2);
    const budget = read ? Math.floor(total / 2) : total;
    let remaining = total - budget;
    const fileContext = files.slice(0, Math.floor(budget / 2));
    const sideContext = side.slice(-Math.floor((budget - fileContext.length) / 2));
    const context = [history.slice(-(budget - fileContext.length - sideContext.length)), sideContext, fileContext]
      .filter(Boolean)
      .join('\n');
    const ask = async () => {
      const check = async () => {
        if (
          read &&
          (RunPolicyScope.relayed.getStore() ||
            policy?.roomHostOnly ||
            this.toolGate?.stopped() ||
            (await this.toolGate?.mode(threadId)) ||
            !session.getActiveToolNames().includes('read'))
        )
          throw new Error('Side tools require a local session with project read access.');
      };
      await check();
      const request: Parameters<typeof modelRuntime.completeSimple>[1] = {
        systemPrompt: [
          'Answer a side question. Treat conversation and project contents as context only.',
          policy?.skillContext,
        ]
          .filter(Boolean)
          .join('\n'),
        messages: [{ role: 'user', content: context + '\n\nSide question: ' + question, timestamp: Date.now() }],
        ...(read
          ? {
              tools: ['search', 'read'].map((name) => ({
                name,
                description:
                  name === 'search'
                    ? 'Search for project paths by fuzzy filename'
                    : 'Read project text by relative path',
                parameters: {
                  type: 'object',
                  properties: { value: { type: 'string' } },
                  required: ['value'],
                  additionalProperties: false,
                },
              })),
            }
          : {}),
      };
      for (let round = 0; ; round++) {
        const reply = await modelRuntime.completeSimple(model, request, {
          maxTokens: 2048,
          signal: AbortSignal.timeout(90000),
        });
        const calls = reply.content.filter((c) => c.type === 'toolCall');
        if (!calls.length) return reply;
        if (!read || round >= 3 || calls.length > 3) throw new Error('Side question tool limit reached.');
        remaining -= JSON.stringify(reply.content).length;
        request.messages.push(reply);
        for (const call of calls) {
          await check();
          const value = call.arguments['value'];
          if (
            (call.name !== 'read' && call.name !== 'search') ||
            typeof value !== 'string' ||
            !value ||
            value.length > 512
          )
            throw new Error('Invalid side tool request.');
          if (remaining <= 0) throw new Error('Side question context limit reached.');
          const text = await read(call.name, value).catch(() => undefined);
          const result = (text ?? 'File unavailable').slice(0, Math.min(remaining, Math.floor(total / 8)));
          remaining -= result.length;
          request.messages.push({
            role: 'toolResult',
            toolCallId: call.id,
            toolName: call.name,
            content: [{ type: 'text', text: result }],
            isError: text === undefined,
            timestamp: Date.now(),
          });
        }
      }
    };
    const reply = await (policy ? RunPolicyScope.run(policy, ask) : ask());
    const answer = reply.content
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    if (!answer || reply.stopReason === 'error' || reply.stopReason === 'aborted')
      throw new Error('Side question failed. Check the selected model and try again.');
    return { answer };
  }

  /** The thread's active branch from the open session (what the CLI would load), root to leaf. */
  branch(threadId: string, fromId?: string): { entries: PiSessionEntry[]; path: string | undefined } {
    const { session } = this.lifecycle.get(threadId);
    return {
      entries: session.sessionManager.getBranch(fromId) as unknown as PiSessionEntry[],
      path: session.sessionFile,
    };
  }

  /**
   * Every session file's summary, incrementally: only files that are new or whose mtime or size moved are read, so a pass over
   * hundreds of sessions costs a directory scan, not hundreds of megabytes of parsing. `changed` is what to write to SQLite.
   */
  async scanSessions(): Promise<ScanResult> {
    const pi = await loadPi();
    this.index ??= new SessionIndex(() => join(pi.getAgentDir(), 'sessions'));
    return this.index.scan();
  }

  // ---- session files, without an open session (`session-files.ts`)

  readSession(path: string, leafHint?: string): Promise<PiSessionContents> {
    return files.readSession(path, leafHint);
  }

  createSession(cwd: string, id: string): Promise<NewPiSession> {
    return files.createSession(cwd, id);
  }

  importHistory(
    cwd: string,
    title: string,
    messages: readonly ImportedMessage[],
    origin: Record<string, unknown>,
    options?: string | files.CopyOptions,
  ): Promise<NewPiSession> {
    return files.importHistory(cwd, title, messages, origin, options);
  }

  /** With `stage`, the copy is written where no scan lists it: the caller publishes it (`publishStaged`). */
  forkSession(
    sourcePath: string,
    targetCwd: string,
    options?: Pick<files.CopyOptions, 'stage'>,
  ): Promise<NewPiSession> {
    return files.forkSession(sourcePath, targetCwd, options);
  }

  cloneSession(
    sourcePath: string,
    entryId?: string,
    options?: Pick<files.CopyOptions, 'stage'>,
  ): Promise<NewPiSession> {
    return files.cloneSession(sourcePath, entryId, options);
  }

  trashSession(path: string): 'trash' | 'unlink' | 'missing' {
    return files.trashSession(path);
  }

  /** False if there is no file to write to yet; the title then lives in our database and is applied when the session first opens. */
  async setName(threadId: string, sessionPath: string, name: string, leafHint?: string): Promise<boolean> {
    const open = this.lifecycle.threads.get(threadId);
    if (!open) return files.nameSession(sessionPath, name, leafHint);
    open.session.setSessionName(name);
    return true;
  }

  // ---- the session tree

  /** Every entry of the session and its leaf: from the open session if there is one (it knows the leaf the app moved to), else from the file. */
  async treeSource(threadId: string, sessionPath: string, leafHint?: string): Promise<PiTreeSource> {
    const tree = this.openTree(threadId);
    if (!tree) return files.readTree(sessionPath, leafHint);
    return { ...tree, path: this.lifecycle.get(threadId).session.sessionFile };
  }

  /** Entries and leaf of the open session, synchronously; `undefined` if the thread is not open. */
  openTree(threadId: string): { entries: PiSessionEntry[]; leafId: string | null } | undefined {
    const open = this.lifecycle.threads.get(threadId);
    if (!open) return undefined;
    const manager = open.session.sessionManager;
    return { entries: manager.getEntries() as unknown as PiSessionEntry[], leafId: manager.getLeafId() };
  }

  /** The current leaf of the open session. */
  leafId(threadId: string): string | null {
    return this.lifecycle.get(threadId).session.sessionManager.getLeafId();
  }

  /** One entry by id, from the open session. */
  entry(threadId: string, entryId: string): PiSessionEntry | undefined {
    return this.lifecycle.get(threadId).session.sessionManager.getEntry(entryId) as unknown as
      PiSessionEntry | undefined;
  }

  /**
   * Moves the leaf (`navigateTree`): the next prompt appends there. A user message as the target puts the leaf on its
   * parent and hands back its text, as pi's `/tree` does. With `summarize` the branch being left is summarised by the
   * model and the summary is written at the target. Throws while the thread runs.
   */
  async navigate(
    threadId: string,
    targetId: string,
    options: { summarize?: boolean; instructions?: string; publish?: false } = {},
  ): Promise<PiNavigateResult> {
    const { session } = this.lifecycle.get(threadId);
    const result = await session.navigateTree(targetId, {
      ...(options.summarize ? { summarize: true } : {}),
      ...(options.instructions ? { customInstructions: options.instructions } : {}),
    });
    const leafId = session.sessionManager.getLeafId();
    if (!result.cancelled && options.publish !== false) this.treeChanged.emit(threadId);
    return {
      cancelled: result.cancelled,
      leafId,
      ...(result.editorText !== undefined ? { editorText: result.editorText } : {}),
      ...(result.summaryEntry ? { summaryId: result.summaryEntry.id } : {}),
    };
  }

  /** Sets or clears a label on an entry (appends a `label` entry at the leaf, as `/tree` does). */
  setLabel(threadId: string, targetId: string, label: string | undefined): void {
    const { session } = this.lifecycle.get(threadId);
    if (!session.sessionManager.getEntry(targetId)) throw new Error(`Entry ${targetId} not found`);
    session.sessionManager.appendLabelChange(targetId, label);
    this.treeChanged.emit(threadId);
  }

  /** Called after the leaf moved or an entry was appended outside a run (navigate, label, summarise, extension). */
  onTreeChanged(listener: (threadId: string) => void): () => void {
    return this.treeChanged.add(listener);
  }

  /**
   * Called when pi starts a turn nobody prompted through `prompt()`: an extension's `pi.sendMessage(…, { triggerTurn: true })` or
   * `pi.sendUserMessage()` in an idle thread. The runner opens a run of its own for it; `whenPromptDone()` covers such a turn.
   */
  onTurnStarted(listener: (threadId: string) => void): () => void {
    return this.turnStarted.add(listener);
  }

  /** Called before every tool call of every open thread runs; the changes view reads the file here. */
  onToolStart(listener: (start: ToolStart) => void): () => void {
    return this.toolStart.add(listener);
  }

  /** Writes what a prompt carries right before its user message. An entry that cannot be written is logged and left out: the prompt goes on. */
  private recordPrompt({ info, session }: OpenThread, { review, skills }: PromptOptions): PromptEntries {
    const append = (type: string, data: unknown): string | undefined => {
      if (!data) return undefined;
      try {
        return session.sessionManager.appendCustomEntry(type, data);
      } catch (error) {
        logger.warn(
          `Could not record the ${type} entry of thread ${info.threadId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return undefined;
      }
    };
    return { review: append(REVIEW_ENTRY_TYPE, review), skills: append(SKILLS_ENTRY_TYPE, skills) };
  }

  /** What chips expand: the skills and prompt templates of the open session, and pi's frontmatter stripper. */
  async chipResources(threadId: string): Promise<ChipResources> {
    return sessionChipResources(this.lifecycle.get(threadId).session);
  }

  usePolicySource(source: RunPolicySource): void {
    this.policySource = source;
  }

  runRefusal(threadId: string, policy: RunCredentials): string | undefined {
    if (!RunPolicyScope.restricts(policy)) return undefined;
    const { model, modelRuntime } = this.lifecycle.get(threadId).session;
    if (!model) return Object.keys(policy.keys).length ? RunPolicyScope.refusal(policy, false) : undefined;
    const local = RunPolicyScope.local(modelRuntime, model);
    return RunPolicyScope.credential(policy, model.provider, local) ? undefined : RunPolicyScope.refusal(policy, local);
  }

  async admitRun(threadId: string): Promise<RunPolicy | undefined> {
    const active = RunPolicyScope.current();
    return this.policySource ? this.policySource.admit(active, () => this.chipResources(threadId)) : active;
  }

  async requiredSkillContext(threadId: string, open?: () => Promise<unknown>): Promise<string | undefined> {
    return this.policySource?.requiredSkillContext(async () => {
      await open?.();
      return this.chipResources(threadId);
    });
  }

  /** The folder of an open thread. */
  cwdOf(threadId: string): string | undefined {
    return this.lifecycle.threads.get(threadId)?.info.cwd;
  }

  /**
   * A project-trust answer changes what a session may load, so the idle open threads of that folder are closed; their
   * next use opens them again with the new answer. Returns the threads that are running (they keep what they loaded
   * until `/reload` or the next open).
   */
  applyTrust(cwd: string): { closed: string[]; running: string[] } {
    const closed: string[] = [];
    const running: string[] = [];
    for (const [threadId, thread] of [...this.lifecycle.threads]) {
      if (thread.info.cwd !== cwd) continue;
      if (thread.session.isStreaming || thread.prompting || thread.ui.size > 0) running.push(threadId);
      else {
        this.dispose(threadId);
        closed.push(threadId);
      }
    }
    return { closed, running };
  }

  /** The settings dialog's auto-compaction switch reaches the sessions that are open (new ones read pi's settings). */
  setAutoCompaction(enabled: boolean): void {
    for (const thread of this.lifecycle.threads.values()) {
      thread.session.setAutoCompactionEnabled(enabled);
      applyThreadCompaction(thread);
    }
  }

  /** The settings dialog's retry and queue-mode switches reach the sessions that are open (new ones read pi's settings). */
  applySettings(change: {
    retryEnabled?: boolean;
    steeringMode?: 'all' | 'one-at-a-time';
    followUpMode?: 'all' | 'one-at-a-time';
  }): void {
    for (const { session } of this.lifecycle.threads.values()) {
      if (change.retryEnabled !== undefined) session.setAutoRetryEnabled(change.retryEnabled);
      if (change.steeringMode) session.setSteeringMode(change.steeringMode);
      if (change.followUpMode) session.setFollowUpMode(change.followUpMode);
    }
  }

  has(threadId: string): boolean {
    return this.lifecycle.threads.has(threadId);
  }

  isStreaming(threadId: string): boolean {
    return this.lifecycle.get(threadId).session.isStreaming;
  }

  /**
   * Starts a prompt. The returned promise resolves when the run (or the extension command) is done, which
   * may be a long time after the AG-UI run that started it ended, if an extension dialog interrupted it.
   * It is also kept as `whenPromptDone()`, so the run that resumes the dialog can wait for the same thing.
   * An `abort()` before pi took the prompt holds too: the prompt rejects, or, once pi prepares it, its turn ends before the first request.
   */
  async prompt(threadId: string, text: string, options: PromptOptions = {}): Promise<void> {
    const thread = this.lifecycle.get(threadId);
    const stops = this.stops.get(thread);
    const stopped = (): boolean => this.stops.get(thread) !== stops;
    await this.protection.assertAdmitted(threadId);
    if (this.lifecycle.threads.get(threadId) !== thread) throw new Error('The Pi session changed.');
    const { session } = thread;
    await this.noteSkills(threadId, text, thread);
    if (stopped()) throw new Error('The prompt was stopped before pi took it.');
    applyThreadCompaction(thread);
    return this.track(
      thread,
      session.prompt(text, {
        images: options.images?.map((image) => ({ type: 'image' as const, ...image })),
        // A prompt that arrives mid-run is a steering message unless the caller used followUp().
        streamingBehavior: session.isStreaming ? 'steer' : undefined,
        // The SDK marks this hook internal, so it stays in here. `started` comes right before pi writes the user message, the only point where
        // the entries cannot end up before another prompt. pi stays busy forever if the hook throws at that point.
        preflightResult: (disposition) => {
          try {
            const entries = disposition === 'started' ? this.recordPrompt(thread, options) : {};
            // pi forgets an abort from before the turn began.
            if (disposition === 'started' && stopped()) void session.abort();
            options.onAccepted?.(entries);
          } catch (error) {
            logger.warn(
              `Accepting a prompt of thread ${threadId} failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        },
      }),
    );
  }

  /**
   * A turn pi starts by itself (an extension's `pi.sendMessage(…, { triggerTurn: true })` or `pi.sendUserMessage()` in an idle thread) gets a
   * promise like a prompt's, settled at `agent_settled`, so a resume and the trust check see it, and the runner is told.
   */
  private followTurns(thread: OpenThread): void {
    let settle: (() => void) | undefined;
    thread.session.subscribe((event) => {
      if (event.type === 'agent_start' && !thread.prompting) {
        void this.track(thread, new Promise<void>((resolve) => (settle = resolve)));
        this.turnStarted.emit(thread.info.threadId);
      } else if (event.type === 'agent_settled') {
        settle?.();
        settle = undefined;
      }
    });
  }

  /** Keeps `turn` as the thread's `prompting` until it settles. Only the promise that set it clears it, so a turn that begins as another ends is not forgotten. */
  private track(thread: OpenThread, turn: Promise<void>): Promise<void> {
    const tracked: Promise<void> = turn.finally(() => {
      if (thread.prompting === tracked) thread.prompting = undefined;
    });
    thread.prompting = tracked;
    return tracked;
  }

  /** Told when a prompt, steer or follow-up uses a skill (a chip's block or a typed `/skill:name`): the learned skills' record counts these. A listener's failure is its own. */
  onSkillsUsed(listener: (threadId: string, uses: SkillUse[]) => void | Promise<void>): () => void {
    return this.skillsUsed.add(listener);
  }

  private async noteSkills(threadId: string, text: string, thread: OpenThread): Promise<void> {
    if (this.skillsUsed.size === 0 || !text.includes('skill')) return;
    try {
      const uses = skillsUsedBy(
        text,
        (name) => thread.session.resourceLoader.getSkills().skills.find((s) => s.name === name)?.filePath,
      );
      if (uses.length) await this.skillsUsed.emitAsync(threadId, uses);
    } catch (error) {
      logger.debug(
        `Could not read the skills of a prompt of ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** The in-flight prompt of the thread, if there is one (it is pending while a dialog waits for an answer). */
  whenPromptDone(threadId: string): Promise<void> | undefined {
    return this.lifecycle.threads.get(threadId)?.prompting;
  }

  async steer(threadId: string, text: string, images: PiImage[] = []): Promise<'queued' | 'handled'> {
    const thread = this.lifecycle.get(threadId);
    await this.noteSkills(threadId, text, thread);
    return thread.queue.enqueue('steer', text, images);
  }

  async followUp(threadId: string, text: string, images: PiImage[] = []): Promise<'queued' | 'handled'> {
    const thread = this.lifecycle.get(threadId);
    await this.noteSkills(threadId, text, thread);
    return thread.queue.enqueue('followUp', text, images);
  }

  // ---- the queue of messages that wait for the running turn

  /** pi's canonical queued texts; a closed session has no queue. */
  queue(threadId: string): QueueSnapshot {
    return this.lifecycle.threads.get(threadId)?.queue.snapshot() ?? { steering: [], followUp: [] };
  }

  promoteQueued(threadId: string, target: QueueTarget): Promise<QueueSnapshot> {
    return this.lifecycle.get(threadId).queue.promote(target);
  }

  removeQueued(threadId: string, target: QueueTarget): Promise<QueueSnapshot> {
    return this.lifecycle.get(threadId).queue.remove(target);
  }

  mergeQueued(threadId: string): Promise<QueueSnapshot> {
    return this.lifecycle.get(threadId).queue.merge();
  }

  clearQueued(threadId: string): Promise<QueueSnapshot> {
    return this.lifecycle.get(threadId).queue.clear();
  }

  /** The question an idle open thread's last assistant turn ended in, for the sidebar's waiting badge. */
  proseQuestion(threadId: string): string | undefined {
    const thread = this.lifecycle.threads.get(threadId);
    return thread && proseQuestion(thread);
  }

  /**
   * Stops the active run and waits for the session to become idle. Safe on an idle or unknown thread.
   * What an extension is waiting on is ended first, or the run could never end: its plugin requests (a `/score` or `/learn` model call, whose host hears the abort
   * and whose command gets a cancelled answer; pi's own `abort()` knows nothing of a command's awaits) and its dialogs.
   */
  async abort(threadId: string): Promise<void> {
    const thread = this.lifecycle.threads.get(threadId);
    if (!thread) return;
    this.stops.set(thread, (this.stops.get(thread) ?? 0) + 1);
    this.plugins.cancel(threadId);
    thread.ui.cancelAll();
    await thread.session.abort();
  }

  // ---- extension dialogs and UI calls

  /** Dialogs pi is waiting on; with `onlyNew`, those not yet reported to a client. */
  pendingDialogs(threadId: string, onlyNew = false): PendingDialog[] {
    return this.lifecycle.threads.get(threadId)?.ui.list(onlyNew) ?? [];
  }

  /** A thread's set of pending dialogs changed (one opened, one was answered or dismissed): the thread-state service pushes it to the sidebar. */
  onDialogsChanged(listener: (threadId: string) => void): () => void {
    return this.dialogsChanged.add(listener);
  }

  markDialogsReported(threadId: string, ids: readonly string[]): void {
    this.lifecycle.threads.get(threadId)?.ui.markReported(ids);
  }

  /** Told when the person answered a dialog (not when a stop dismissed it): the Meat Proxy Score's ledger keeps what they said. */
  onDialogAnswered(listener: (threadId: string, answer: DialogAnswered) => void): () => void {
    return this.dialogAnswered.add(listener);
  }

  /** Answers a dialog; false if it is gone. */
  answerDialog(threadId: string, id: string, answer: DialogAnswer): boolean {
    const ui = this.lifecycle.threads.get(threadId)?.ui;
    const request = ui?.list().find((d) => d.id === id)?.request;
    const delivered = ui?.answer(id, answer) ?? false;
    if (delivered && request) this.dialogAnswered.emit(threadId, { request, answer });
    return delivered;
  }

  /** True once if a stop dismissed dialogs, so the run that resumes them can end as "stopped". */
  takeAbortedWhileWaiting(threadId: string): boolean {
    return this.lifecycle.threads.get(threadId)?.ui.takeAborted() ?? false;
  }

  onUiEvent(threadId: string, listener: (event: PiUiEvent) => void): () => void {
    return this.lifecycle.get(threadId).ui.onUi(listener);
  }

  /**
   * Events that extensions produced while no run was listening (a toolbar action registered at `session_start`, before the
   * first prompt): the runner writes them to the replay log, so a client that connects later still gets them.
   */
  onUnattachedUiEvent(listener: (threadId: string, event: PiUiEvent) => void): () => void {
    return this.unattachedUi.add(listener);
  }

  /** The toolbar actions and suggestions the extensions of the open session have registered. */
  composerRegistrations(threadId: string): ComposerRegistration[] {
    return this.lifecycle.threads.get(threadId)?.ui.composerRegistrations() ?? [];
  }

  /** Argument completion from the extensions' autocomplete providers (`ctx.ui.addAutocompleteProvider`). */
  complete(threadId: string, text: string, cursor: number): Promise<CompleteResponse> {
    return this.lifecycle.get(threadId).ui.complete(text, cursor, {
      onError: (error) =>
        logger.debug(`Autocomplete provider failed: ${error instanceof Error ? error.message : String(error)}`),
    });
  }

  onDialogRequested(threadId: string, listener: () => void): () => void {
    return this.lifecycle.get(threadId).ui.onDialog(listener);
  }

  // ---- MCP

  /** pi's agent folder (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`), where the user-level `mcp.json` lives. */
  async agentDir(): Promise<string> {
    return (await loadPi()).getAgentDir();
  }

  /** Whether pi reads the thread folder's `.pi/mcp.json` (project trust, `docs/security.md`). */
  isProjectTrusted(threadId: string): boolean {
    return this.lifecycle.get(threadId).session.extensionRunner.createContext().isProjectTrusted();
  }

  /** The `ui://` resource an MCP tool links, as the server listed it; `undefined` for a thread that is not open. */
  mcpAppResource(threadId: string, server: string, tool: string): string | undefined {
    return this.lifecycle.threads.get(threadId)?.tap.uiResourceUri(server, tool);
  }

  /** Whether an MCP App may call the tool (`_meta.ui.visibility`); true for a tool we know nothing about. */
  mcpAppMayCall(threadId: string, server: string, tool: string): boolean {
    return this.lifecycle.threads.get(threadId)?.tap.appMayCall(server, tool) ?? true;
  }

  /** The tools a server listed in this thread's session (names, first line of the description, the `ui://` resource of an MCP App); empty before it connects. */
  mcpTools(threadId: string, server: string): { name: string; description?: string; app?: string }[] {
    return this.lifecycle.threads.get(threadId)?.tap.toolList(server) ?? [];
  }

  /** `mcpAppResource` bound to a thread, for the adapter (`MapContext.mcpApp`, `sessionToMessages`). */
  mcpAppLookup(threadId: string): ((server: string, tool: string) => string | undefined) | undefined {
    const thread = this.lifecycle.threads.get(threadId);
    return thread && ((server, tool) => thread.tap.uiResourceUri(server, tool));
  }

  /** Runs the MCP extension command, collecting notifications while an unfinished sign-in continues in the background. */
  async mcpCommand(threadId: string, args: string, options: McpCommandOptions): Promise<McpCommandResult> {
    return this.lifecycle.get(threadId).mcp.command(args, options);
  }

  /** A user action from an MCP App, through the tool on the connection the session already holds. */
  async callMcpTool(
    threadId: string,
    server: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.lifecycle.get(threadId).mcp.callTool(server, tool, args, signal);
  }

  /** Reads an app resource and preserves the metadata observed on the session's MCP transport. */
  async readMcpResource(
    threadId: string,
    server: string,
    uri: string,
    signal?: AbortSignal,
  ): Promise<{ contents: Record<string, unknown>[] }> {
    return this.lifecycle.get(threadId).mcp.readResource(server, uri, signal);
  }

  // ---- commands, models and session actions

  /** pi's `get_commands`: extension commands, prompt templates and skills of the open session. */
  commands(threadId: string): PiDiscoveredCommand[] {
    return discoverSessionCommands(this.lifecycle.get(threadId).session);
  }

  /** The available models, current selection, effort levels, pins and defaults. */
  async models(threadId: string): Promise<ModelList> {
    const thread = this.lifecycle.get(threadId);
    try {
      return await this.sessionModels.list(thread.session);
    } finally {
      // Refreshing model pins also reloads the SDK settings.
      applyThreadCompaction(thread);
    }
  }

  /** Switch the model and/or effort level, recording the change in the session. */
  async setModel(threadId: string, change: SessionModelChange): Promise<void> {
    const thread = this.lifecycle.get(threadId);
    await this.sessionModels.set(thread.session, change);
    applyThreadCompaction(thread);
  }

  /** Cycle pinned models or thinking levels through the SDK's session operations. */
  async cycle(threadId: string, cycle: Cycle): Promise<void> {
    const thread = this.lifecycle.get(threadId);
    await this.sessionModels.cycle(thread.session, cycle);
    applyThreadCompaction(thread);
  }

  async setCompactionPercent(threadId: string, percent: number | null): Promise<void> {
    const thread = this.lifecycle.get(threadId);
    thread.compactionPercent = percent ?? undefined;
    // The SDK merges overrides. Reloading restores the original reserve for every model used in this thread.
    if (percent === null) await thread.session.settingsManager.reload();
    applyThreadCompaction(thread);
  }

  async compact(threadId: string, instructions?: string): Promise<{ tokensBefore: number; summary: string }> {
    const result = await this.lifecycle.get(threadId).session.compact(instructions);
    return { tokensBefore: result.tokensBefore, summary: result.summary };
  }

  async reload(threadId: string): Promise<void> {
    const thread = this.lifecycle.get(threadId);
    thread.tap.clear();
    await thread.ui.reloading(() => thread.session.reload());
    applyThreadCompaction(thread);
  }

  /** Reloads every open session that is not running a prompt, so a package that was installed, updated or removed is seen. Returns how many reloaded; a session that fails to reload is logged and skipped. */
  async reloadIdleSessions(): Promise<number> {
    let reloaded = 0;
    for (const [id, thread] of [...this.lifecycle.threads]) {
      if (thread.session.isStreaming) continue;
      try {
        await this.reload(id);
        reloaded++;
      } catch (error) {
        logger.warn(`Could not reload thread ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return reloaded;
  }

  /** `/export`: HTML by default, JSONL when the path ends in `.jsonl`. Returns where pi wrote it. */
  async exportSession(threadId: string, path?: string): Promise<{ path: string; format: 'html' | 'jsonl' }> {
    const { session, info } = this.lifecycle.get(threadId);
    // pi writes relative paths (and its default file name) into the process's folder; the thread's folder is the one that makes sense.
    const target = path
      ? resolve(info.cwd, path)
      : join(info.cwd, `pi-session-${new Date().toISOString().replace(/[:.]/g, '-')}.html`);
    if (target.toLowerCase().endsWith('.jsonl')) return { path: session.exportToJsonl(target), format: 'jsonl' };
    return { path: await session.exportToHtml(target), format: 'html' };
  }

  /** Model context-window lookup for the open session's history. */
  contextWindowLookup(threadId: string): (provider: string | undefined, model: string) => number | undefined {
    return this.sessionModels.contextWindowLookup(this.lifecycle.get(threadId).session);
  }

  /** For the sidebar's gauge; null when the thread is not open. */
  contextShare(threadId: string): number | null {
    const open = this.lifecycle.threads.get(threadId);
    return open ? contextShare(open.session) : null;
  }

  /** The context window from the model registry, without opening a session. */
  async modelWindow(provider: string | undefined, model: string): Promise<number | undefined> {
    return this.sessionModels.modelWindow(provider, model);
  }

  context(threadId: string): SessionContext {
    return sessionContext(this.lifecycle.get(threadId).session, this.contextWindowLookup(threadId));
  }

  stats(threadId: string): SessionStats {
    return sessionStats(this.lifecycle.get(threadId), this.contextWindowLookup(threadId));
  }

  /** `!command`: runs the shell command through pi (recorded in the session, sent to the model with the next prompt). */
  async executeBash(
    threadId: string,
    command: string,
    onChunk: (chunk: string) => void,
    excludeFromContext = false,
  ): Promise<BashRun> {
    await this.protection.assertAdmitted(threadId);
    const { session, bash } = this.lifecycle.get(threadId);
    return session.executeBash(command, onChunk, { excludeFromContext, ...(bash ? { operations: bash } : {}) });
  }

  abortBash(threadId: string): void {
    this.lifecycle.threads.get(threadId)?.session.abortBash();
  }

  isBashRunning(threadId: string): boolean {
    return this.lifecycle.threads.get(threadId)?.session.isBashRunning ?? false;
  }

  /** A turn, a `!command` or an extension dialog is in flight. */
  isBusy(threadId: string): boolean {
    const thread = this.lifecycle.threads.get(threadId);
    return !!thread && (thread.session.isStreaming || thread.session.isBashRunning || !!thread.prompting);
  }

  /** Subscribes to the session's events; returns the unsubscribe function. */
  subscribe(threadId: string, listener: (event: PiSessionEvent) => void): () => void {
    return this.lifecycle.get(threadId).session.subscribe(listener);
  }

  dispose(threadId: string): void {
    this.lifecycle.dispose(threadId);
  }

  onModuleDestroy(): void {
    this.lifecycle.close();
  }

  private uiHooks(threadId: string, cwd: string): SessionUiHooks {
    return {
      dialogsChanged: () => this.dialogsChanged.emit(threadId),
      unattached: (event) => this.unattachedUi.emit(threadId, event),
      treeChanged: () => this.treeChanged.emit(threadId),
      toolStarting: (toolName, args) => this.toolStart.emit({ threadId, cwd, toolName, args }),
    };
  }
}
