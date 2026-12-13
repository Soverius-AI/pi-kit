import { EventType, type BaseEvent, type RunAgentInput } from '@ag-ui/core';
import { interruptFinished } from '@pi-kit/pi-adapter';
import type { UiBridge } from '../../../pi/ui-bridge';
import { toAnswer } from '../../run-input';

type Send = (event: BaseEvent) => void;

/** A single Freehand loop can span several AG-UI streams while a Pi extension asks for approval. */
export class FreehandRun {
  readonly controller = new AbortController();
  done = Promise.resolve();
  suspendedRunId?: string;
  private ui?: UiBridge;
  private started = false;
  private stream?: { runId: string; send: Send };
  constructor(
    private readonly threadId: string,
    runId: string,
    send: Send,
    private readonly withdrawn: (runId: string) => void,
  ) {
    this.stream = { runId, send };
  }

  get dialogs() {
    return this.ui?.list() ?? [];
  }

  attach(ui: UiBridge, toolId: () => string | undefined) {
    this.ui = ui;
    ui.activeToolCallId = toolId;
    ui.onDialog(() => {
      // No user turn exists during SDK initialization. Fail closed on startup dialogs.
      if (!this.started || this.controller.signal.aborted) ui.cancelAll();
      else this.interrupt();
    });
    ui.onChange(() => {
      // A reply reattaches the stream before settling dialogs. If the extension itself
      // withdrew the last one, abort before its continuation can request another tool.
      if (this.suspendedRunId && !ui.size && !this.controller.signal.aborted) {
        this.controller.abort();
        this.withdrawn(this.suspendedRunId);
      }
    });
    this.controller.signal.addEventListener('abort', () => ui.cancelAll(), { once: true });
  }

  private interrupt() {
    if (!this.stream || !this.dialogs.length) return;
    const { runId, send } = this.stream;
    this.suspendedRunId = runId;
    this.stream = undefined;
    send(interruptFinished(this.threadId, runId, this.dialogs));
  }

  send = (event: BaseEvent) => {
    if (!this.stream) return;
    if (event.type === EventType.RUN_STARTED) this.started = true;
    this.stream.send(
      event.type === EventType.RUN_FINISHED ? ({ ...event, runId: this.stream.runId } as BaseEvent) : event,
    );
  };

  /** Validate the entire batch before admission and again before settling any dialog. */
  answers(input: RunAgentInput) {
    const pending = this.dialogs;
    const entries = input.resume ?? [];
    if (
      !this.ui ||
      this.stream ||
      !entries.length ||
      new Set(entries.map((e) => e.interruptId)).size !== entries.length
    )
      throw new Error('No matching Freehand approval.');
    return entries.map((e) => {
      const dialog = pending.find((d) => d.id === e.interruptId);
      if (!dialog || (e.status !== 'resolved' && e.status !== 'cancelled'))
        throw new Error('Invalid Freehand approval.');
      return {
        id: dialog.id,
        answer: e.status === 'cancelled' ? { status: 'cancelled' as const } : toAnswer(e.payload, dialog.request),
      };
    });
  }

  resume(input: RunAgentInput, send: Send) {
    const answers = this.answers(input);
    if (!this.ui) throw new Error('No matching Freehand approval.');
    this.suspendedRunId = undefined;
    this.stream = { runId: input.runId, send };
    send({ type: EventType.RUN_STARTED, threadId: this.threadId, runId: input.runId } as BaseEvent);
    for (const { id, answer } of answers) this.ui.answer(id, answer);
    this.interrupt();
  }
}
