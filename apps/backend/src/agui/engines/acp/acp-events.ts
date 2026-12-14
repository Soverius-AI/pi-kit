import { randomUUID } from 'node:crypto';
import { SessionUpdate, ToolCallContent, type ToolCallUpdate } from '@agentclientprotocol/sdk/experimental/v2';
import { type AcpActivityView, plainText } from './acp-activity';
import { type BaseEvent, EventType } from '@ag-ui/core';
import { activityId } from '@pi-kit/protocol';
import { parseUnifiedPatch } from '@pi-kit/pi-adapter';

/** One ACP prompt may span several AG-UI runs (permission interrupts). */
export class AcpEvents {
  private block?: { messageId: string; thought: boolean; native: string };
  private readonly messages = new Map<string, string>();
  private readonly messageIds = new Map<string, string[]>();
  private readonly terminals = new Map<string, Buffer>();
  private readonly tools = new Map<string, { id: string; call: ToolCallUpdate; done: boolean }>();

  constructor(
    private readonly emit: (event: BaseEvent) => void,
    private readonly activity: AcpActivityView,
  ) {}

  update(update: SessionUpdate): void {
    if (SessionUpdate.isAgentMessageChunk(update) || SessionUpdate.isAgentThoughtChunk(update)) {
      const delta = plainText([update.content]);
      this.messages.set(update.messageId, (this.messages.get(update.messageId) ?? '') + delta);
      this.text(update.messageId, delta, update.sessionUpdate === 'agent_thought_chunk');
    } else if (SessionUpdate.isAgentMessage(update) || SessionUpdate.isAgentThought(update)) {
      if (update.content === undefined) return;
      const previous = this.messages.get(update.messageId) ?? '';
      const text = plainText(update.content);
      this.messages.set(update.messageId, text);
      if (text.startsWith(previous))
        this.text(update.messageId, text.slice(previous.length), update.sessionUpdate === 'agent_thought');
      else {
        // AG-UI deltas append. Fold destructive revisions into the canonical snapshot instead of duplicating text.
        const ids = this.messageIds.get(update.messageId) ?? [];
        for (const [index, messageId] of ids.entries())
          this.emit({
            type: EventType.CUSTOM,
            name: 'message.replace',
            value: { messageId, text: index === 0 ? text : '' },
          } as BaseEvent);
      }
    } else if (SessionUpdate.isToolCallUpdate(update)) this.tool(update);
    else if (SessionUpdate.isToolCallContentChunk(update)) {
      const content = this.tools.get(update.toolCallId)?.call.content ?? [];
      content.push(update.content);
      this.tool({ toolCallId: update.toolCallId, content }, [update.content]);
    } else if (SessionUpdate.isTerminalUpdate(update) && update.output !== undefined) {
      this.terminals.set(update.terminalId, Buffer.from(update.output?.data ?? '', 'base64').subarray(-65536));
    } else if (SessionUpdate.isTerminalOutputChunk(update)) {
      const current = this.terminals.get(update.terminalId) ?? Buffer.alloc(0);
      this.terminals.set(
        update.terminalId,
        Buffer.concat([current, Buffer.from(update.data, 'base64')]).subarray(-65536),
      );
    }
  }

  private text(native: string, delta: string, thought: boolean) {
    if (!delta) return;
    if (this.block?.thought !== thought || this.block.native !== native) {
      this.closeText();
      const messageId = randomUUID();
      this.block = { messageId, thought, native };
      const ids = this.messageIds.get(native) ?? [];
      ids.push(messageId);
      this.messageIds.set(native, ids);
      if (thought) this.emit({ type: EventType.REASONING_START, messageId, timestamp: Date.now() } as BaseEvent);
      this.emit({
        type: thought ? EventType.REASONING_MESSAGE_START : EventType.TEXT_MESSAGE_START,
        role: thought ? 'reasoning' : 'assistant',
        messageId,
      } as BaseEvent);
    }
    this.emit({
      type: thought ? EventType.REASONING_MESSAGE_CONTENT : EventType.TEXT_MESSAGE_CONTENT,
      messageId: this.block.messageId,
      delta,
    } as BaseEvent);
  }

  closeText(): void {
    if (!this.block) return;
    const { messageId, thought } = this.block;
    this.block = undefined;
    this.emit({ type: thought ? EventType.REASONING_MESSAGE_END : EventType.TEXT_MESSAGE_END, messageId } as BaseEvent);
    if (thought) this.emit({ type: EventType.REASONING_END, messageId, timestamp: Date.now() } as BaseEvent);
  }

  tool(update: ToolCallUpdate, additions = update.content): string {
    this.closeText();
    let tool = this.tools.get(update.toolCallId);
    if (tool?.done) return tool.id;
    if (!tool) {
      // A server can reuse its call ids in later turns. Keep the durable transcript ids unique.
      const toolCallId = randomUUID();
      tool = { id: toolCallId, call: update, done: false };
      this.tools.set(update.toolCallId, tool);
      this.emit({
        type: EventType.TOOL_CALL_START,
        toolCallId,
        toolCallName: update.title || update.name || update.kind || 'Tool',
      } as BaseEvent);
      this.emit({
        type: EventType.TOOL_CALL_ARGS,
        toolCallId,
        delta: JSON.stringify(update.rawInput ?? {}),
      } as BaseEvent);
      this.emit({ type: EventType.TOOL_CALL_END, toolCallId } as BaseEvent);
    } else tool.call = { ...tool.call, ...update };
    const { id: toolCallId, call } = tool;
    for (const part of additions ?? []) {
      if (!ToolCallContent.isDiff(part) || part.patch?.format !== 'git_patch') continue;
      const path = part.changes
        .map((change) => change.path)
        .filter((value) => typeof value === 'string')
        .join(', ');
      const hunks = parseUnifiedPatch(part.patch.text);
      this.emit({
        type: EventType.ACTIVITY_SNAPSHOT,
        messageId: activityId.diff(toolCallId),
        activityType: 'pi.diff',
        content: { path, hunks, toolCallId },
        replace: true,
      } as BaseEvent);
    }
    if (update.status === 'completed' || update.status === 'failed' || update.status === 'cancelled') {
      const text: string[] = [];
      for (const part of call.content ?? []) {
        if (ToolCallContent.isContent(part)) text.push(plainText([part.content]));
        if (ToolCallContent.isTerminal(part)) text.push(this.terminals.get(part.terminalId)?.toString() ?? '');
        if (ToolCallContent.isDiff(part) && !part.patch)
          text.push(part.changes.map((change) => change.path).join(', '));
      }
      tool.done = true;
      if (update.status === 'completed') this.activity.toolCompleted(call);
      this.emit({
        type: EventType.TOOL_CALL_RESULT,
        role: 'tool',
        messageId: randomUUID(),
        toolCallId,
        content: text.join('\n') || JSON.stringify(call.rawOutput) || update.status,
        metadata: { status: update.status },
      } as BaseEvent);
    }
    return toolCallId;
  }

  finish(): void {
    this.closeText();
    for (const [toolCallId, tool] of this.tools) {
      if (tool.done) continue;
      const background = this.activity.isBackground(tool.call);
      this.tool({
        toolCallId,
        status: background ? 'completed' : 'failed',
        rawOutput: background ? 'Continuing in the background.' : 'No result received.',
      });
    }
  }
}
