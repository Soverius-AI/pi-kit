import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { Inject, Injectable } from '@nestjs/common';
import { localBash, runFreehand, type FreehandEvent } from '@pi-kit/freehand';
import { z } from 'zod';
import type { BackendConfig } from '../../../app/config';
import { CONFIG } from '../../../app/config.token';
import { ThreadsRepository } from '../../../db/threads.repository';
import { importedMessage } from '../../../pi/session-files';
import { loadPi } from '../../../pi/load-pi';
import { openFreehandTools } from '../../../pi/freehand-tools';
import type { EngineContext, EngineProvider, EngineState } from '../engine-registry';
import { prepareLocalRun } from '../local-agent';
import { FreehandRun } from './freehand-run';
import { createModelRuntime } from '../../../pi/model-runtime';
import { PiSessionService } from '../../../pi/pi-session.service';
import { RunPolicyScope } from '../../../pi/run-policy';
import { TrustService } from '../../../pi/trust.service';
import { ThreadStatusService } from '../../../threads/thread-status.service';
import { ThreadsService } from '../../../threads/threads.service';
import { newestUserMessage, withInput } from '../../run-input';

const settings = z.object({
  harnessOptions: z
    .object({ model: z.string().optional(), reviewed: z.literal('yes').optional() })
    .strict()
    .optional(),
});

class FreehandEvents {
  private textId?: string;
  private toolId?: string;
  get currentTool() {
    return this.toolId;
  }
  private streamed = false;
  constructor(private readonly emit: (event: BaseEvent) => void) {}

  private text(delta: string) {
    if (!delta) return;
    if (!this.textId) {
      this.textId = randomUUID();
      this.emit({ type: EventType.TEXT_MESSAGE_START, messageId: this.textId, role: 'assistant' } as BaseEvent);
    }
    this.emit({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: this.textId, delta } as BaseEvent);
    this.streamed = true;
  }
  private closeText() {
    if (this.textId) this.emit({ type: EventType.TEXT_MESSAGE_END, messageId: this.textId } as BaseEvent);
    this.textId = undefined;
  }
  private result(content: string, failed: boolean) {
    if (!this.toolId) return;
    this.emit({
      type: EventType.TOOL_CALL_RESULT,
      messageId: randomUUID(),
      toolCallId: this.toolId,
      role: 'tool',
      content,
      metadata: { status: failed ? 'failed' : 'completed' },
    } as BaseEvent);
    this.toolId = undefined;
  }
  update(event: FreehandEvent) {
    switch (event.type) {
      case 'text':
        this.text(event.delta);
        break;
      case 'retry':
        if (event.discardText) {
          this.closeText();
          this.streamed = false;
        }
        break;
      case 'tool_start':
        this.closeText();
        this.streamed = false;
        this.toolId = randomUUID();
        this.emit({ type: EventType.TOOL_CALL_START, toolCallId: this.toolId, toolCallName: event.name } as BaseEvent);
        this.emit({
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: this.toolId,
          delta: JSON.stringify(event.args),
        } as BaseEvent);
        this.emit({ type: EventType.TOOL_CALL_END, toolCallId: this.toolId } as BaseEvent);
        break;
      case 'tool_end':
        this.result(event.output, event.isError);
        break;
      case 'meter': {
        this.emit({ type: EventType.CUSTOM, name: 'freehand.usage', value: event.meter } as BaseEvent);
        const { input, output, costKnown, costUsd } = event.meter;
        // The shared status event survives AG-UI hydration. Pi's usage dialog needs a Pi session file.
        if (!input && !output) break;
        const text = `Freehand · ↑ ${input} · ↓ ${output}` + (costKnown ? ' · $' + costUsd.toFixed(2) : '');
        this.emit({ type: EventType.CUSTOM, name: 'pi.status', value: { key: 'Freehand', text } } as BaseEvent);
        break;
      }
    }
  }
  finish(text?: string) {
    if (text && !this.streamed) this.text(text);
    this.closeText();
    this.result('Interrupted.', true);
  }
}

/** Freehand uses the local model catalog and owns its memory. UI history lives in the AG-UI log. */
@Injectable()
export class FreehandSessions implements EngineProvider {
  readonly kind = 'freehand';
  private readonly active = new Map<string, FreehandRun>();
  private withdrawn?: (threadId: string, runId: string) => void;
  constructor(
    private readonly rows: ThreadsRepository,
    private readonly threads: ThreadsService,
    private readonly pi: PiSessionService,
    private readonly trust: TrustService,
    private readonly status: ThreadStatusService,
    @Inject(CONFIG) private readonly config: BackendConfig,
  ) {
    threads.onDeleted(async (id) => {
      await this.stop(id);
      await rm(this.directory(id), { recursive: true, force: true });
    });
  }

  private directory(id: string) {
    return resolve(this.config.dataDir, 'freehand-' + createHash('sha256').update(id).digest('hex'));
  }

  assertHost(): void {
    RunPolicyScope.assertExternalAgentHost(this.config);
  }

  assertRunAllowed(input: RunAgentInput) {
    // As with ACP a paired client may answer an existing dialog. No new turn or model is admitted.
    if (RunPolicyScope.relayed.getStore() && input.resume?.length) this.assertHost();
    else RunPolicyScope.assertLocal(this.config);
    const run = this.active.get(input.threadId);
    if (input.resume?.length) {
      if (!run) throw new Error('Freehand does not accept permission replies without a pending approval.');
      run.answers(input);
    } else if (run) throw new Error('Freehand is already running.');
  }

  onWithdrawn(listener: NonNullable<FreehandSessions['withdrawn']>) {
    if (this.withdrawn) throw new Error('Freehand already has a withdrawal listener.');
    this.withdrawn = listener;
  }

  prepare(context: EngineContext) {
    return prepareLocalRun(this, context);
  }

  state(id: string): EngineState {
    const run = this.active.get(id);
    const dialogs = run?.dialogs ?? [];
    return { dialogs, running: !!run && !dialogs.length, suspendedRunId: run?.suspendedRunId };
  }

  async stop(id: string) {
    const run = this.active.get(id);
    if (!run) return;
    run.controller.abort();
    await run.done;
  }

  async close() {
    const runs = [...this.active.values()];
    for (const run of runs) run.controller.abort();
    await Promise.allSettled(runs.map((run) => run.done));
  }

  async run(
    input: RunAgentInput,
    send: (event: BaseEvent) => void,
    beforePrompt: () => Promise<boolean>,
    signal: AbortSignal,
  ) {
    const id = input.threadId;
    this.assertRunAllowed(input);
    if (input.resume?.length) {
      const active = this.active.get(id);
      if (!active) throw new Error('No matching Freehand approval.');
      active.resume(input, send);
      return;
    }
    const run = new FreehandRun(id, input.runId, send, (runId) => this.withdrawn?.(id, runId));
    this.active.set(id, run);
    const combined = AbortSignal.any([signal, run.controller.signal]);
    run.done = this.prompt(input, run, beforePrompt, combined).catch((error: unknown) => {
      if (combined.aborted)
        run.send({
          type: EventType.RUN_FINISHED,
          threadId: id,
          runId: input.runId,
          result: { aborted: true },
        } as BaseEvent);
      else
        run.send({
          type: EventType.RUN_ERROR,
          message: error instanceof Error ? error.message : 'Freehand failed.',
        } as BaseEvent);
    });
    try {
      await run.done;
    } finally {
      this.active.delete(id);
      if (run.suspendedRunId && run.controller.signal.aborted) await this.status.touch(id);
    }
  }

  private async prompt(
    input: RunAgentInput,
    turn: FreehandRun,
    beforePrompt: () => Promise<boolean>,
    signal: AbortSignal,
  ) {
    const send = turn.send;
    const { threadId, runId } = input;
    const text = newestUserMessage(input.messages)?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('Freehand requires a text prompt.');
    const options = settings.parse(input.forwardedProps ?? {}).harnessOptions;
    const row = await this.threads.prepareLocalRun(threadId, 'freehand');
    const cwd = row.sessionCwd;
    if (!(await this.trust.allowsExternalAgent(cwd))) throw new Error('Trust this folder before running Freehand.');
    if (await this.pi.admitRun(threadId)) throw new Error('Freehand cannot enforce this run policy.');
    if (row.freehandModel && options?.model && row.freehandModel !== options.model)
      throw new Error('Start a new Freehand thread to switch models.');
    const key = row.freehandModel ?? options?.model;
    if (!key) throw new Error('Select a model for Freehand.');
    signal.throwIfAborted();
    const sdk = await loadPi();
    const runtime = RunPolicyScope.scopeCredentials(await createModelRuntime(sdk, { signal }));
    const model = runtime.getAvailableSnapshot().find((m) => m.api !== 'pi-virtual' && m.provider + '/' + m.id === key);
    if (!model) throw new Error('This Freehand model is unavailable. Check your provider connection.');
    const bash = localBash(sdk.createLocalBashOperations);
    if (!(await beforePrompt())) return;
    signal.throwIfAborted();
    const events = new FreehandEvents(send);
    const host =
      row.harness.kind === 'freehand' && row.harness.extended
        ? await openFreehandTools(
            sdk,
            cwd,
            threadId,
            this.trust,
            runtime,
            model,
            (ui) => turn.attach(ui, () => events.currentTool),
            signal,
          )
        : undefined;
    let answer: string | undefined;
    try {
      const result = await runFreehand(text, {
        cwd,
        model,
        runtime,
        bash,
        extended: host?.extended,
        signal,
        sessionDir: row.engineRevision
          ? resolve(this.directory(threadId), String(row.engineRevision))
          : this.directory(threadId),
        initialMessages:
          row.engineRevision && !row.freehandModel
            ? (await this.threads.engineHistory(threadId)).map(importedMessage)
            : undefined,
        requireExisting: !!row.freehandModel,
        onReady: async () => {
          signal.throwIfAborted();
          if (!row.freehandModel) await this.rows.bindFreehandModel(threadId, key);
          signal.throwIfAborted();
          send(withInput({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent, input));
          this.status.listChanged();
        },
        onEvent: (event) => {
          if (event.type === 'transcript' && event.status === 'interrupted' && options?.reviewed !== 'yes')
            throw new Error('Interrupted Freehand command. Inspect your workspace before continuing.');
          events.update(event);
        },
      });
      answer = result.text;
      if (model.contextWindow > 0)
        await this.rows.setContext(
          threadId,
          Math.min(100, Math.round((100 * result.meter.context) / model.contextWindow)),
          null,
        );
    } finally {
      events.finish(answer);
      await host?.close();
    }
    send({ type: EventType.RUN_FINISHED, threadId, runId } as BaseEvent);
  }
}
