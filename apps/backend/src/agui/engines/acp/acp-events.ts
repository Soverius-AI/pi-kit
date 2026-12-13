import { randomUUID } from 'node:crypto';
import type { SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk/unstable';
import { type BaseEvent, EventType } from '@ag-ui/core';
import { parseUnifiedPatch } from '@pi-kit/pi-adapter';
import { createPatch } from 'diff';

/** One ACP prompt may span several AG-UI runs (permission interrupts). */
export class AcpEvents {
  private block?: { messageId: string; thought: boolean };
  private readonly tools = new Map<string, { id: string; result?: string; done: boolean }>();

  constructor(private readonly emit: (event: BaseEvent) => void) {}

  update(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (update.content.type !== 'text' || !update.content.text) return;
        const thought = update.sessionUpdate === 'agent_thought_chunk';
        if (this.block?.thought !== thought) {
          this.closeText();
          const messageId = randomUUID();
          this.block = { messageId, thought };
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
          delta: update.content.text,
        } as BaseEvent);
        break;
      }
      case 'tool_call':
      case 'tool_call_update':
        this.tool(update);
    }
  }

  closeText(): void {
    if (!this.block) return;
    const { messageId, thought } = this.block;
    this.block = undefined;
    this.emit({ type: thought ? EventType.REASONING_MESSAGE_END : EventType.TEXT_MESSAGE_END, messageId } as BaseEvent);
    if (thought) this.emit({ type: EventType.REASONING_END, messageId, timestamp: Date.now() } as BaseEvent);
  }

  tool(update: ToolCallUpdate): string {
    this.closeText();
    let tool = this.tools.get(update.toolCallId);
    if (!tool) {
      // A server can reuse its call ids in later turns. Keep the durable transcript ids unique.
      const toolCallId = randomUUID();
      tool = { id: toolCallId, done: false };
      this.tools.set(update.toolCallId, tool);
      this.emit({
        type: EventType.TOOL_CALL_START,
        toolCallId,
        toolCallName: update.title || update.kind || 'Tool',
      } as BaseEvent);
      this.emit({
        type: EventType.TOOL_CALL_ARGS,
        toolCallId,
        delta: JSON.stringify(update.rawInput ?? {}),
      } as BaseEvent);
      this.emit({ type: EventType.TOOL_CALL_END, toolCallId } as BaseEvent);
    }
    const toolCallId = tool.id;
    if (tool.done) return toolCallId;
    const text: string[] = [];
    for (const part of update.content ?? []) {
      if (part.type === 'content' && part.content.type === 'text') text.push(part.content.text);
      if (part.type === 'diff') {
        const hunks = parseUnifiedPatch(createPatch(part.path, part.oldText ?? '', part.newText));
        this.emit({
          type: EventType.ACTIVITY_SNAPSHOT,
          messageId: `diff-${toolCallId}-${part.path}`,
          activityType: 'pi.diff',
          content: { path: part.path, hunks, toolCallId },
          replace: true,
        } as BaseEvent);
      }
    }
    if (text.length) tool.result = text.join('\n');
    else if (update.rawOutput !== undefined) tool.result = JSON.stringify(update.rawOutput);
    if (update.status === 'completed' || update.status === 'failed') {
      tool.done = true;
      this.emit({
        type: EventType.TOOL_CALL_RESULT,
        role: 'tool',
        messageId: randomUUID(),
        toolCallId,
        content: tool.result || update.status,
        metadata: { status: update.status },
      } as BaseEvent);
    }
    return toolCallId;
  }

  finish(): void {
    this.closeText();
    for (const [toolCallId, tool] of this.tools)
      if (!tool.done) this.tool({ toolCallId, status: 'failed', rawOutput: 'No result received.' });
  }
}
