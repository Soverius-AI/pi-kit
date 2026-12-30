import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import {
  RequestPermissionSubject,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionUpdate,
} from '@agentclientprotocol/sdk/experimental/v2';
import { type HarnessOption, type AcpTaskAction, isModelSetting } from '@pi-kit/protocol';
import { connectAcp, type AcpDriver } from './acp-driver';
import type { AcpProvider } from './acp-process';
import { AcpActivityView, cancelled } from './acp-activity';
import { type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { type Observable, ReplaySubject } from 'rxjs';
import { interruptFinished, isTerminal, type PendingDialog } from '@pi-kit/pi-adapter';
import { AcpEvents } from './acp-events';

/** Give even an ambiguous native name such as "Once" an explicit decision and scope. */
export function permissionChoices(options: RequestPermissionRequest['options']): Map<string, string> {
  const choices = new Map<string, string>();
  for (const { name, optionId, kind } of options) {
    if (!['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(kind)) continue;
    const allow = kind === 'allow_once' || kind === 'allow_always';
    const always = kind === 'allow_always' || kind === 'reject_always';
    const action = allow ? 'Allow' : 'Deny';
    const label = always ? `Always ${action.toLowerCase()}` : `${action} once`;
    const detail = name.trim();
    const normalized = detail.toLowerCase().replace(/\breject\b/g, 'deny');
    const generic = [
      '',
      always ? 'always' : 'once',
      action.toLowerCase(),
      label.toLowerCase(),
      kind.replace('_', ' ').replace('reject', 'deny'),
    ];
    const base = generic.includes(normalized) ? label : `${label} · ${detail}`;
    let key = base;
    for (let n = 2; choices.has(key); n++) key = `${base} #${n}`;
    choices.set(key, optionId);
  }
  return choices;
}

type Permission = {
  dialog: PendingDialog;
  choices: Map<string, string>;
  resolve: (response: RequestPermissionResponse) => void;
};

/** A turn the agent started while the previous one was still detaching. `work` replays its content in order. */
type FollowUp = { completion: Promise<string>; work: (() => void)[]; stopped?: boolean };

/**
 * Selections of a previous session. `settings` holds model and effort, `modes` the permission modes of a live session.
 * `categories` holds what the client showed for each explicit change. Older clients omit it, so the options the
 * user chose from stand in. Those are this session's own, unless `shown` names the ones of another session.
 * A branch sets `shown`, because the user never saw the session it opens.
 * `modelOnly` refuses every explicit permission mode, whatever the client showed. Cloud runs set it.
 */
export type CarriedOptions = {
  settings?: Record<string, string>;
  modes?: Record<string, string>;
  categories?: Record<string, HarnessOption['category']>;
  shown?: HarnessOption[];
  modelOnly?: boolean;
};

/** The agent refused to change this option. Options after it were not attempted. */
export class RefusedSetting extends Error {
  constructor(
    readonly configId: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** One child and one native session per thread. An interrupt detaches the observer, never the prompt. */
export class AcpSession {
  private readonly lifetime = new AbortController();
  readonly activity: AcpActivityView;
  private driver?: AcpDriver;
  private sessionId?: string;
  private events?: AcpEvents;
  private turn?: Promise<void>;
  private suspended?: string;
  /** `held` until the prompt is inserted and its branch saved. An approval must not end a run that has not started. */
  private run?: { id: string; send: (event: BaseEvent) => void; held?: boolean };
  private readonly buffered: BaseEvent[] = [];
  private readonly pending: Permission[] = [];
  /** Oldest first. Native updates always belong to the newest turn. */
  private readonly followUps: FollowUp[] = [];
  private stopped = false;
  constructor(
    readonly threadId: string,
    readonly cwd: string,
    private readonly provider: AcpProvider,
    private readonly disconnected: () => void,
    changed: () => void,
    private readonly onTurn: (runId: string, events: Observable<BaseEvent>, stop: () => Promise<void>) => void,
  ) {
    this.activity = new AcpActivityView(changed);
  }

  act(child: string, action: AcpTaskAction) {
    const driver = this.driver;
    if (!driver) throw new Error('No live ACP session.');
    return this.activity.act(child, action, (id, work) => driver.cancel(id, work));
  }

  get ready(): boolean {
    return this.sessionId !== undefined;
  }

  get busy(): boolean {
    return (!!this.turn || !!this.driver?.busy) && !this.pending.length;
  }

  get suspendedRunId(): string | undefined {
    return this.suspended;
  }

  get dialogs(): PendingDialog[] {
    return this.pending.map(({ dialog }) => dialog);
  }

  get options(): HarnessOption[] {
    return this.driver?.options ?? [];
  }

  private opening?: Promise<string>;
  open(existing: string | null): Promise<string> {
    return (this.opening ??= this.initialize(existing));
  }

  private async initialize(existing: string | null): Promise<string> {
    // Keep early command and child announcements. Replayed parent messages never enter the durable log.
    const early: { id: string; update: SessionUpdate }[] = [];

    const driver = (this.driver = await connectAcp(
      this.provider,
      this.cwd,
      {
        update: (id, update) => {
          if (!this.sessionId) {
            if (early.length === 512) early.shift();
            early.push({ id, update });
            return;
          }
          this.update(id, update);
        },
        permission: (request, signal) => this.permission(request, signal),
        turn: (completion) => this.follow(completion),
        disconnected: () => {
          this.cancelPermissions();
          this.activity.close();
          this.disconnected();
        },
      },
      this.lifetime.signal,
    ));
    const id = await driver.open(this.cwd, existing);
    this.lifetime.signal.throwIfAborted();
    this.sessionId = id;
    this.activity.attach(id, driver.version, this.provider.id);
    for (const entry of early.splice(0)) this.update(entry.id, entry.update);
    return id;
  }

  private configuring: Promise<unknown> = Promise.resolve();
  private settled = false;

  /** Until the first configuration succeeds, `options` can still be the agent's defaults. */
  get configured(): boolean {
    return this.settled;
  }

  /**
   * Carried settings come from a previous session, so only the first configuration applies them.
   * Discovery and a send can overlap. They take turns, and explicit changes stay on top.
   * `categories`, `shown` and `modelOnly` belong to the explicit changes, so they always apply.
   * The agent can still change a mode afterwards. The returned check throws if it no longer has the requested ones.
   */
  configure(changes: Record<string, string>, carried: CarriedOptions = {}, signal?: AbortSignal) {
    const { categories, shown, modelOnly } = carried;
    const result = this.configuring.then(async () => {
      const confirmModes = await this.apply(changes, this.settled ? { categories, shown, modelOnly } : carried, signal);
      this.settled = true;
      return confirmModes;
    });
    this.configuring = result.catch(() => undefined);
    return result;
  }

  /** Saved model and effort are best effort. A live permission mode must survive the handoff. */
  private async apply(
    changes: Record<string, string>,
    { settings = {}, modes = {}, categories = {}, shown, modelOnly }: CarriedOptions,
    signal?: AbortSignal,
  ) {
    const sessionId = this.sessionId;
    if (!sessionId || !this.driver) throw new Error('The session is not ready.');
    const initial = this.options;
    // Cloud may never choose a mode. Refuse one that is already known before the model or anything else changes.
    if (modelOnly && initial.some((option) => Object.hasOwn(changes, option.id) && !isModelSetting(option)))
      throw new ForbiddenException('Cloud cannot change agent permissions.');
    // Selecting a model can replace the effort choices. Apply it first even if the user
    // touched effort first, then validate each remaining value against the new options.
    const model = initial.find((option) => option.category === 'model');
    const entries = Object.entries({ ...settings, ...modes, ...changes }).sort(
      ([a], [b]) => Number(b === model?.id) - Number(a === model?.id),
    );
    // A new process or a model change can offer the same ID as something else, including a permission mode.
    // An explicit change only applies under the category the user chose it from. Older clients omit the
    // category, so for them the options the user chose from stand in: by default the ones from before this change.
    const offered = shown ?? initial;
    const repurposed = (option: HarnessOption) => {
      const seen = categories[option.id] ?? offered.find((item) => item.id === option.id)?.category;
      // Never infer consent to a mode from its ID alone.
      return seen ? seen !== option.category : !isModelSetting(option);
    };
    const requiredModes = new Map(Object.entries(modes));
    for (const [configId, value] of entries) {
      signal?.throwIfAborted();
      const explicit = Object.hasOwn(changes, configId);
      const option = this.options.find((item) => item.id === configId);
      if (!option?.choices.some((item) => item.id === value) || (explicit && repurposed(option))) {
        if (!explicit) continue;
        throw new Error('Unsupported agent setting.');
      }
      // The first check saw the options from before the model change. Only the current one counts.
      if (explicit && modelOnly && !isModelSetting(option))
        throw new ForbiddenException('Cloud cannot change agent permissions.');
      // An agent can reuse an id. A saved model must never select a permission mode.
      if (!explicit && isModelSetting(option) !== Object.hasOwn(settings, configId)) continue;
      if (explicit && !isModelSetting(option)) requiredModes.set(configId, value);
      if (option.current === value) continue;
      try {
        await this.driver.configure(sessionId, configId, value);
      } catch (error) {
        throw new RefusedSetting(configId, error);
      }
    }
    const confirmModes = () => {
      for (const [id, value] of requiredModes) {
        const mode = this.options.find((option) => option.id === id);
        if (
          !mode ||
          isModelSetting(mode) ||
          mode.current !== value ||
          !mode.choices.some((choice) => choice.id === value)
        )
          throw new Error('The agent can no longer keep the requested permission mode.');
      }
    };
    // A later configuration change may have replaced the mode or reset its value.
    confirmModes();
    return confirmModes;
  }

  private update(id: string, update: SessionUpdate): void {
    this.activity.update(id, update);
    if (id !== this.sessionId) return;
    const next = this.followUps.at(-1);
    if (next) next.work.push(() => this.events?.update(update));
    else this.events?.update(update);
  }

  private permission(
    request: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> | RequestPermissionResponse {
    const choices = permissionChoices(request.options);
    if (signal.aborted || !choices.size) return cancelled;
    if (request.sessionId !== this.sessionId || this.activity.background.permission(request))
      return this.activity.permission(request, choices, signal);
    const next = this.followUps.at(-1);
    if (next)
      return new Promise((resolve) => {
        // Another queued turn means this one has already ended natively. Its question must not reach the later turn.
        next.work.push(() =>
          resolve(next.stopped || this.followUps.length ? cancelled : this.permission(request, signal)),
        );
      });
    if (!this.events || this.stopped) return cancelled;
    const subject = request.subject;
    const toolCallId =
      subject && RequestPermissionSubject.isToolCall(subject) ? this.events.tool(subject.toolCall) : undefined;
    const dialog: PendingDialog = {
      id: randomUUID(),
      request: {
        method: 'select',
        title: request.title || `${this.provider.name} requests permission`,
        toolCallId,
        options: [...choices.keys()],
        agent: this.provider.name,
      },
    };
    return new Promise((resolve) => {
      const withdraw = () => {
        const index = this.pending.findIndex((p) => p.dialog === dialog);
        if (index >= 0) this.pending.splice(index, 1);
        resolve(cancelled);
      };
      signal.addEventListener('abort', withdraw, { once: true });
      this.pending.push({
        dialog,
        choices,
        resolve: (response) => {
          signal.removeEventListener('abort', withdraw);
          resolve(response);
        },
      });
      this.interrupt();
    });
  }

  private interrupt(): void {
    if (!this.run || this.run.held) return;
    this.events?.closeText();
    this.suspended = this.run.id;
    this.run.send(interruptFinished(this.threadId, this.run.id, this.dialogs));
    this.run = undefined;
  }

  private permissionsFor(input: RunAgentInput) {
    const answers = input.resume ?? [];
    if (!answers.length || new Set(answers.map((entry) => entry.interruptId)).size !== answers.length) return;
    const validated = answers.map((entry) => {
      const permission = this.pending.find((p) => p.dialog.id === entry.interruptId);
      const value = (entry.payload as { value?: string } | undefined)?.value;
      const optionId = entry.status === 'resolved' && value && permission?.choices.get(value);
      if (!permission || (entry.status !== 'cancelled' && (entry.status !== 'resolved' || !optionId))) return;
      return { permission, optionId };
    });
    return validated.every((entry) => !!entry) ? validated : undefined;
  }

  canResume(input: RunAgentInput): boolean {
    return !!this.permissionsFor(input);
  }

  resume(input: RunAgentInput, send: (event: BaseEvent) => void): void {
    this.suspended = undefined;
    this.run = { id: input.runId, send };
    for (const event of this.buffered.splice(0)) send(event);
    const validated = this.permissionsFor(input);
    if (validated) {
      for (const { permission, optionId } of validated) {
        this.pending.splice(this.pending.indexOf(permission), 1);
        permission.resolve(optionId ? { outcome: { outcome: 'selected', optionId } } : cancelled);
      }
    }
    if (this.pending.length) this.interrupt();
  }

  /**
   * `begin` runs once the agent has the prompt. A branch returns the host's save from it. The agent already works
   * by then, so its output is held until the save succeeds, and the turn fails if it does not.
   * Nothing here waits before the prompt is sent.
   */
  prompt(
    runId: string,
    text: string,
    send: (event: BaseEvent) => void,
    begin: () => void | Promise<void>,
    accepted?: () => Promise<void>,
  ): Promise<void> {
    if (!this.sessionId || !this.driver || this.busy) throw new Error('The session is unavailable or busy.');
    // A v2 rejection means the message was never inserted. Order early updates behind the acknowledgment,
    // and behind the host's write when the prompt starts a branch.
    const early: BaseEvent[] = [];
    const run = {
      id: runId,
      held: true,
      send: (event: BaseEvent) => {
        if (!run.held || isTerminal(event)) send(event);
        else early.push(event);
      },
    };
    this.run = run;
    const release = () => {
      run.held = false;
      for (const event of early.splice(0)) send(event);
      if (this.run === run && this.pending.length) this.interrupt();
    };
    const response = this.driver.prompt(this.sessionId, text, () => {
      const saved = begin();
      return saved ? saved.then(release) : release();
    });
    return this.beginTurn(response, accepted);
  }

  private follow(completion: Promise<string>) {
    if (!this.turn) return this.startFollowUp({ completion, work: [] });
    // The current turn is over natively, so nothing waits for its permissions anymore.
    // Close its tools before later updates change what runs in the background.
    if (!this.followUps.length) {
      this.cancelPermissions();
      this.events?.finish();
    }
    // The follow-up can fail before anything waits for it.
    completion.catch(() => undefined);
    this.followUps.push({ completion, work: [] });
  }

  private startFollowUp({ completion, work }: FollowUp) {
    const id = randomUUID();
    const events = new ReplaySubject<BaseEvent>();
    events.next({ type: EventType.RUN_STARTED, threadId: this.threadId, runId: id } as BaseEvent);
    this.run = {
      id,
      send: (event) => {
        events.next(event);
        if (isTerminal(event)) events.complete();
      },
    };
    const turn = this.beginTurn(completion);
    this.onTurn(id, events, async () => {
      if (this.turn === turn) await this.stop();
    });
    for (const replay of work) replay();
  }

  private beginTurn(response: Promise<string>, accepted?: () => Promise<void>) {
    this.stopped = false;
    this.events = new AcpEvents(
      (event) => (this.run ? this.run.send(event) : this.buffered.push(event)),
      this.activity,
    );
    this.turn = this.finishPrompt(response, accepted);
    return this.turn;
  }

  private async finishPrompt(response: Promise<string>, accepted?: () => Promise<void>): Promise<void> {
    let failure: unknown;
    try {
      const stopReason = await response;
      if (stopReason === 'cancelled') this.stopped = true;
      else if (stopReason !== 'end_turn') failure = new Error(`${this.provider.name} stopped (${stopReason}).`);
    } catch (error) {
      failure = error;
    }
    this.events?.finish();
    this.activity.finishTurn();
    this.turn = undefined;
    this.events = undefined;
    this.cancelPermissions();
    const run = this.run;
    this.run = undefined;
    this.buffered.length = 0;
    // Detach before the first session binding writes to disk. A native follow-up may
    // already be streaming by the time that write finishes.
    const stopped = this.stopped;
    const next = this.followUps.shift();
    if (next) this.startFollowUp(next);
    if (!failure && !stopped && accepted) {
      try {
        await accepted();
      } catch (error) {
        failure = error;
      }
    }
    if (!run) return;
    run.send(
      failure && !stopped
        ? ({
            type: EventType.RUN_ERROR,
            message: failure instanceof Error ? failure.message : `${this.provider.name} disconnected.`,
          } as BaseEvent)
        : ({
            type: EventType.RUN_FINISHED,
            threadId: this.threadId,
            runId: run.id,
            outcome: { type: stopped ? 'cancelled' : 'success' },
            result: { aborted: stopped },
          } as BaseEvent),
    );
  }

  private cancelPermissions(): void {
    this.suspended = undefined;
    for (const { resolve } of this.pending.splice(0)) resolve(cancelled);
  }

  async stop(): Promise<void> {
    // A snapshot or trust check can be in progress while the previous session is idle.
    // Only tear down a child that hasn't finished opening yet.
    if (!this.sessionId) return this.close();
    const turn = this.turn;
    if (!turn || this.stopped) return turn;
    this.stopped = true;
    const next = this.followUps.at(-1);
    if (next) next.stopped = true;
    this.cancelPermissions();
    const timeout = setTimeout(() => this.close(), 1500).unref();
    try {
      void this.driver?.cancel(this.sessionId).catch(() => {
        if (this.turn === turn) this.close();
      });
      // Wait for the negotiated protocol’s foreground completion.
      await turn;
    } finally {
      clearTimeout(timeout);
    }
  }

  close(): void {
    this.cancelPermissions();
    this.activity.close();
    if (this.ready) this.driver?.close();
    else this.lifetime.abort();
  }
}
