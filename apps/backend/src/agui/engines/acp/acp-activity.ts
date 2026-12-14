import { randomUUID } from 'node:crypto';
import * as acp from '@agentclientprotocol/sdk/experimental/v2';
import { ConflictException } from '@nestjs/common';
import type { AcpActivity, AcpTask, AcpTaskAction } from '@pi-kit/protocol';

import { AntigravityActivity } from './antigravity-activity';
import { AcpBackground } from './acp-background';
import type { AcpDriver } from './acp-driver';

export const cancelled = { outcome: { outcome: 'cancelled' } } as const;
type Entry = AcpTask['entries'][number];
type Permission = { child: AcpTask; choices: Map<string, string>; finish: (option?: string) => void };
const snippet = (value: string) => value.slice(-4000);
const active = (child: AcpTask) => child.state === 'running' || child.state === 'waiting' || !!child.permissions.length;

export function plainText(content?: acp.ContentBlock[] | null) {
  return (
    content
      ?.filter(acp.ContentBlock.isText)
      .map((item) => item.text)
      .join('') ?? ''
  );
}
export function toolText(update: acp.ToolCallUpdate) {
  return (
    update.content
      ?.filter(acp.ToolCallContent.isContent)
      .map((item) => plainText([item.content]))
      .join('\n') ||
    JSON.stringify(update.rawOutput ?? update.rawInput) ||
    ''
  );
}

/** Live state belongs to a connection. Only opaque handles and a bounded preview cross the local API. */
export class AcpActivityView {
  private commands: AcpActivity['commands'] = [];
  private readonly children = new Map<string, AcpTask>();
  private antigravity?: AntigravityActivity;
  readonly background = new AcpBackground();
  private readonly permissions = new Map<string, Permission>();
  private readonly links = new Map<string, Entry>();
  private readonly partials = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private root?: string;
  private version?: 1 | 2;
  constructor(private readonly changed: () => void) {}
  attach(id: string, version: 1 | 2, providerId: string) {
    this.root = id;
    this.version = version;
    if (providerId === 'antigravity' && version === 1)
      this.antigravity = new AntigravityActivity(id, () => this.notify());
    this.notify();
  }
  private notify() {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.changed();
    }, 90).unref();
  }
  get busy() {
    return this.background.visible.length > 0 || [...this.children.values()].some(active);
  }
  snapshot(): AcpActivity {
    return {
      protocolVersion: this.version,
      commands: this.commands,
      tasks: [
        ...this.children.values(),
        ...(this.antigravity?.tasks ?? []),
        ...this.background.visible.map((job) => job.task),
      ],
    };
  }

  isBackground(call: acp.ToolCallUpdate) {
    // A command can stay live through a listed terminal even if the tool itself is unlisted.
    return this.background.visible.some(
      ({ owner, listed, work }) =>
        owner === this.root &&
        listed &&
        (work.kind === 'tool_call'
          ? work.id === call.toolCallId
          : call.content?.some((part) => acp.ToolCallContent.isTerminal(part) && part.terminalId === work.id)),
    );
  }

  toolCompleted(call: acp.ToolCallUpdate) {
    this.antigravity?.launch(call);
  }

  finishTurn() {
    this.antigravity?.finishTurn();
  }

  update(id: string, update: acp.SessionUpdate) {
    const parent = this.children.get(id);
    if (id !== this.root && !parent) return;
    if (this.version === 2 && this.background.update(id, parent?.id, update)) this.notify();
    if (acp.SessionUpdate.isAvailableCommandsUpdate(update)) {
      if (parent) return;
      this.commands = update.availableCommands
        .filter(acp.AvailableCommand.isCommand)
        .filter((item) => /^[^\s/][^\s]*$/.test(item.name))
        .map(({ name, description, input }) => ({
          name,
          description,
          hint: input && acp.AvailableCommandInput.isText(input) ? input.hint : undefined,
        }));
    } else if (acp.SessionUpdate.isSubagentUpdate(update)) {
      const native = update.sessionId;
      if (native === this.root || native === id) return;
      // Prefer native session tracking as soon as the adapter supplies it.
      this.antigravity?.close();
      this.antigravity = undefined;
      let child = this.children.get(native);
      if (!child) {
        if (this.children.size >= 64) {
          const oldest = [...this.children].find(([, item]) => !active(item));
          if (oldest) {
            this.children.delete(oldest[0]);
            for (const [key, entry] of this.links) if (oldest[1].entries.includes(entry)) this.links.delete(key);
          }
        }
        child = {
          id: randomUUID(),
          kind: 'subagent',
          parentId: parent?.id,
          state: 'unknown',
          canCancel: false,
          entries: [],
          permissions: [],
        };
        this.children.set(native, child);
      }
      if (child.parentId !== parent?.id) return;
      if (update.title !== undefined) child.title = update.title ?? undefined;
      if (update.description !== undefined) child.description = update.description ?? undefined;
      if (update.capabilities !== undefined) child.canCancel = !!update.capabilities?.cancel;
      if (update.state !== undefined) this.state(child, update.state);
    } else if (acp.SessionUpdate.isSessionMessage(update)) {
      // A linked message can arrive on both sessions, with both endpoints on each copy.
      const outgoing =
        update.senderSessionId === id ||
        (!update.senderSessionId && !!update.recipientSessionId && update.recipientSessionId !== id);
      const peer = outgoing ? update.recipientSessionId : update.senderSessionId;
      const nested = peer ? this.children.get(peer) : undefined;
      const child = nested && nested.parentId === parent?.id ? nested : parent;
      if (!child) return;
      const fromParent = child === parent ? !outgoing : outgoing;
      const link = outgoing ? update.recipientMessageId : update.senderMessageId;
      const key = JSON.stringify([id, update.messageId]);
      const mirror = peer && link ? JSON.stringify([peer, link]) : undefined;
      const entry =
        this.links.get(key) ??
        (mirror ? this.links.get(mirror) : undefined) ??
        this.entry(child, randomUUID(), fromParent ? 'task' : 'reply');
      this.links.set(key, entry);
      if (mirror) this.links.set(mirror, entry);
      if (update.content !== undefined) entry.text = snippet(plainText(update.content));
      else if (this.partials.has(key)) entry.text = this.partials.get(key) ?? '';
      this.partials.delete(key);
    } else if (acp.SessionUpdate.isSessionMessageChunk(update)) {
      const key = JSON.stringify([id, update.messageId]);
      const entry = this.links.get(key);
      const text = snippet((this.partials.get(key) ?? entry?.text ?? '') + plainText([update.content]));
      if (entry) entry.text = text;
      else if (this.partials.size < 60 || this.partials.has(key)) this.partials.set(key, text);
    } else if (parent) this.childUpdate(parent, update);
    else return;
    this.notify();
  }
  private state(child: AcpTask, state: acp.StateUpdate | null) {
    child.error = undefined;
    if (state && acp.StateUpdate.isIdle(state)) {
      child.state =
        state.stopReason === 'end_turn'
          ? 'finished'
          : state.stopReason === 'cancelled'
            ? 'cancelled'
            : state.stopReason
              ? 'failed'
              : 'idle';
      if (acp.IdleStateUpdate.isError(state)) child.error = state.error?.message;
    } else
      child.state = state?.state === 'running' ? 'running' : state?.state === 'requires_action' ? 'waiting' : 'unknown';
  }
  private entry(child: AcpTask, id: string, kind: Entry['kind']) {
    const known = child.entries.find((item) => item.id === id);
    if (known) return known;
    if (child.entries.length >= 60) {
      const first = child.entries.shift();
      for (const [key, entry] of this.links) if (entry === first) this.links.delete(key);
    }
    const entry: Entry = { id, kind, text: '' };
    child.entries.push(entry);
    return entry;
  }
  private childUpdate(child: AcpTask, update: acp.SessionUpdate) {
    if (acp.SessionUpdate.isStateUpdate(update)) this.state(child, update);
    if (acp.SessionUpdate.isAgentMessage(update) && update.content !== undefined)
      this.entry(child, 'text:' + update.messageId, 'text').text = snippet(plainText(update.content));
    if (acp.SessionUpdate.isAgentMessageChunk(update)) {
      const entry = this.entry(child, 'text:' + update.messageId, 'text');
      entry.text = snippet(entry.text + plainText([update.content]));
    }
    if (acp.SessionUpdate.isToolCallUpdate(update)) {
      const entry = this.entry(child, 'tool:' + update.toolCallId, 'tool');
      if (update.title !== undefined || !entry.text) entry.text = update.title || update.name || update.kind || 'Tool';
      if (update.status !== undefined) entry.status = update.status ?? undefined;
      if (update.content !== undefined || update.rawOutput !== undefined || update.rawInput !== undefined)
        entry.detail = snippet(toolText(update));
    }
    if (acp.SessionUpdate.isToolCallContentChunk(update)) {
      const entry = this.entry(child, 'tool:' + update.toolCallId, 'tool');
      entry.detail = snippet(
        (entry.detail ?? '') + toolText({ toolCallId: update.toolCallId, content: [update.content] }),
      );
    }
    if (acp.SessionUpdate.isPlanUpdate(update)) {
      const plan = update.plan;
      const entry = this.entry(child, 'plan:' + plan.planId, 'plan');
      entry.text = snippet(
        acp.PlanUpdateContent.isItems(plan)
          ? plan.entries.map((item) => item.content).join('\n')
          : acp.PlanUpdateContent.isMarkdown(plan)
            ? plan.content
            : '',
      );
    }
    if (acp.SessionUpdate.isPlanRemoved(update))
      child.entries = child.entries.filter((entry) => entry.id !== 'plan:' + update.planId);
  }

  permission(request: acp.RequestPermissionRequest, choices: Map<string, string>, signal: AbortSignal) {
    const child = this.background.permission(request) ?? this.children.get(request.sessionId);
    if (!child || signal.aborted || !choices.size) return cancelled;
    const subject = request.subject;
    const detail =
      subject && acp.RequestPermissionSubject.isToolCall(subject)
        ? JSON.stringify(subject.toolCall.rawInput)
        : subject && acp.RequestPermissionSubject.isCommand(subject)
          ? subject.command
          : request.description;
    const id = randomUUID();
    child.permissions.push({ id, title: request.title, detail: snippet(detail ?? ''), choices: [...choices.keys()] });
    this.notify();
    return new Promise<acp.RequestPermissionResponse>((resolve) => {
      const abort = () => finish();
      const finish = (optionId?: string) => {
        signal.removeEventListener('abort', abort);
        this.permissions.delete(id);
        child.permissions = child.permissions.filter((item) => item.id !== id);
        resolve(optionId ? { outcome: { outcome: 'selected', optionId } } : cancelled);
        this.notify();
      };
      signal.addEventListener('abort', abort, { once: true });
      this.permissions.set(id, { child, choices, finish });
    });
  }
  async act(id: string, action: AcpTaskAction, cancel: AcpDriver['cancel']) {
    const target = [...this.children].find(([, child]) => child.id === id);
    const job = this.background.visible.find((job) => job.task.id === id);
    const child = target?.[1] ?? job?.task;
    if (!child) throw new ConflictException('Unknown background task.');
    if (action.type === 'cancel') {
      if (!child.canCancel || !active(child)) throw new ConflictException('This task cannot be stopped.');
      if (job) return cancel(job.owner, job.work);
      if (target) return cancel(target[0]);
      throw new ConflictException('Unknown subagent.');
    }
    const pending = this.permissions.get(action.request);
    const option = action.choice === null ? undefined : pending?.choices.get(action.choice);
    if (!pending || pending.child !== child || (action.choice !== null && !option))
      throw new ConflictException('Invalid or expired permission.');
    pending.finish(option);
  }
  close() {
    this.antigravity?.close();
    for (const permission of this.permissions.values()) permission.finish();
    clearTimeout(this.timer);
  }
}
