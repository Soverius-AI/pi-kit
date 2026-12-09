import { type BaseEvent, type Message, type MessagesSnapshotEvent, EventType } from '@ag-ui/core';
import { Injectable } from '@nestjs/common';
import { CLOUD_CHAT_REPLAY_HEADER, REMOTE_ATTACHMENT_ENCODED, REMOTE_IMAGE_MIME_TYPES } from '@pi-kit/remote-protocol';
import { PiAgentRunner, type ReplayProjection } from '../agui/pi-agent-runner';

@Injectable()
export class CloudChatReplay implements ReplayProjection {
  readonly header = CLOUD_CHAT_REPLAY_HEADER;

  constructor(runner: PiAgentRunner) {
    runner.useReplayProjection(this);
  }

  messages(messages: readonly Message[]): Message[] {
    const recent: Message[] = [];
    let imagesLeft = REMOTE_ATTACHMENT_ENCODED;
    for (const message of messages.slice(-80).reverse()) {
      if (message.role === 'user') {
        if (typeof message.content === 'string') {
          recent.push({ id: message.id, role: 'user', content: message.content.slice(-8000) });
          continue;
        }
        let textLeft = 8000;
        const content = message.content
          .filter((part) => {
            if (part.type !== 'image' || part.source.type !== 'data') return part.type === 'text';
            const { value, mimeType } = part.source;
            if (!REMOTE_IMAGE_MIME_TYPES.some((allowed) => allowed === mimeType) || value.length > imagesLeft)
              return false;
            imagesLeft -= value.length;
            return true;
          })
          .map((part) => {
            if (part.type !== 'text') return part;
            const text = part.text.slice(0, textLeft);
            textLeft -= text.length;
            return { type: 'text' as const, text };
          });
        recent.push({ id: message.id, role: 'user', content });
      } else if (message.role === 'assistant') {
        recent.push({
          id: message.id,
          role: 'assistant',
          content: message.content?.slice(-8000),
          toolCalls: message.toolCalls?.slice(0, 60).map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.function.name.slice(0, 100), arguments: '' },
          })),
        });
      } else if (message.role === 'tool') {
        recent.push({ id: message.id, role: 'tool', toolCallId: message.toolCallId, content: '' });
      } else if (message.role === 'system') {
        recent.push({ id: message.id, role: 'system', content: message.content.slice(-1600) });
      }
    }
    return recent.reverse();
  }

  hydration(value: Parameters<ReplayProjection['hydration']>[0]): Record<string, unknown> {
    return { messages: this.messages(value.messages), view: { runError: value.view.runError } };
  }

  event(event: BaseEvent): BaseEvent {
    if (event.type !== EventType.MESSAGES_SNAPSHOT) return event;
    const snapshot = event as MessagesSnapshotEvent;
    return { ...snapshot, messages: this.messages(snapshot.messages) };
  }
}
