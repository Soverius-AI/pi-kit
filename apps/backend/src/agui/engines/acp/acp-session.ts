import { randomUUID } from 'node:crypto';
import {
  RequestPermissionSubject,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionUpdate,
} from '@agentclientprotocol/sdk/experimental/v2';
import type { HarnessOption, AcpTaskAction } from '@pi-kit/protocol';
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

/** One child and one native session per thread. An interrupt detaches the observer, never the prompt. */
export class AcpSession {
  private readonly lifetime = new AbortController();
  readonly activity: AcpActivityView;
  private driver?: AcpDriver;
  private sessionId?: string;
  private events?: AcpEvents;
  private turn?: Promise<void>;
  private suspended?: string;
  private run?: { id: string; send: (event: BaseEvent) => void };
  private readonly buffered: BaseEvent[] = [];
  private readonly pending: Permission[] = [];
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

  async configure(changes: Record<string, string>, signal: AbortSignal): Promise<void> {
    const sessionId = this.sessionId;
    if (!sessionId || !this.driver) throw new Error('The session is not ready.');
    // Selecting a model can replace the effort choices. Apply it first even if the user
    // touched effort first, then validate each remaining value against the new options.
    const model = this.options.find((option) => option.category === 'model')?.id;
    const entries = Object.entries(changes).sort(([a], [b]) => Number(b === model) - Number(a === model));
    for (const [configId, value] of entries) {
      signal.throwIfAborted();
      const option = this.options.find((item) => item.id === configId);
      if (!option?.choices.some((item) => item.id === value)) throw new Error('Unsupported agent setting.');
      if (option.current === value) continue;
      await this.driver.configure(sessionId, configId, value);
    }
  }

  private update(id: string, update: SessionUpdate): void {
    this.activity.update(id, update);
    if (id === this.sessionId) this.events?.update(update);
  }

  private permission(
    request: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> | RequestPermissionResponse {
    const choices = permissionChoices(request.options);
    if (signal.aborted || !choices.size) return cancelled;
    if (request.sessionId !== this.sessionId || this.activity.background.permission(request))
      return this.activity.permission(request, choices, signal);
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
    if (!this.run) return;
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

  prompt(
    runId: string,
    text: string,
    send: (event: BaseEvent) => void,
    start: BaseEvent,
    accepted?: () => Promise<void>,
  ): Promise<void> {
    if (!this.sessionId || !this.driver || this.busy) throw new Error('The session is unavailable or busy.');
    // A v2 rejection means the message was never inserted. Order early updates behind the acknowledgment.
    let inserted = false;
    const early: BaseEvent[] = [];
    const publish = (event: BaseEvent) => {
      if (inserted || event.type === EventType.RUN_ERROR || event.type === EventType.RUN_FINISHED) send(event);
      else early.push(event);
    };
    this.run = { id: runId, send: publish };
    const response = this.driver.prompt(this.sessionId, text, () => {
      inserted = true;
      send(start);
      for (const event of early.splice(0)) send(event);
    });
    return this.beginTurn(response, accepted);
  }

  private follow(completion: Promise<string>) {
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
