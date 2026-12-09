import type { RemoteChatUpdate } from '@pi-kit/remote-protocol';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { BackendClient } from './backend-client';
import { BackendHydrationSchema, BackendThreadSchema, type BackendThread } from './backend-schemas';
import { TranscriptProjection } from './transcript-projection';

export class ChatFollow {
  static readonly maxFollowers = 24;
  static readonly maxTools = 60;
  static readonly deltaLength = 4000;
  static readonly refreshMs = 15_000;
  static readonly retryDelayMs = 100;
  private readonly changes = new EventEmitter().setMaxListeners(ChatFollow.maxFollowers);

  constructor(private readonly backend: BackendClient) {}

  changed(threadId: string): void {
    this.changes.emit(`thread:${threadId}`);
  }

  async follow(
    threadId: string,
    signal: AbortSignal,
    desktopChat: boolean,
    send: (frame: RemoteChatUpdate) => void,
  ): Promise<void> {
    let previous = '';
    while (!signal.aborted) {
      const attempt = new AbortController();
      const deadline = setTimeout(() => attempt.abort(), BackendClient.commandTimeoutMs);
      const connection = AbortSignal.any([signal, attempt.signal]);
      let idle: BackendThread['state'] | undefined;
      try {
        const thread = await this.backend.thread(threadId, connection);
        const tools = new Map<string, string>();
        let ready = false;
        const update = (frame: RemoteChatUpdate) => {
          previous = '';
          send(frame);
        };
        await this.backend.connect(threadId, connection, (event) => {
          if (event.name === 'pi.thread.hydrate') {
            clearTimeout(deadline);
            const transcript = TranscriptProjection.of(
              thread,
              BackendHydrationSchema.parse(event.value),
              true,
              desktopChat,
            );
            for (const message of transcript.messages)
              if (message.role === 'tool' && message.active) tools.set(message.id.slice(5), message.text);
            const next = JSON.stringify(transcript);
            if (next !== previous) send({ type: 'snapshot', transcript });
            previous = next;
            ready = true;
            if (!transcript.running) idle = thread.state;
            return !transcript.running;
          }
          if (!ready) return event.type === 'RUN_ERROR';
          if (event.type === 'MESSAGES_SNAPSHOT' && event.messages) {
            update({
              type: 'snapshot',
              transcript: TranscriptProjection.of(thread, { messages: event.messages }, true, desktopChat),
            });
          } else if (event.type === 'TEXT_MESSAGE_START' && event.messageId) {
            const role = event.role ?? 'assistant';
            if (role === 'assistant' || role === 'user' || role === 'system')
              update({ type: 'message', message: { id: event.messageId, role, text: '' } });
          } else if (event.type === 'TEXT_MESSAGE_CONTENT' && event.messageId && event.delta) {
            for (let offset = 0; offset < event.delta.length; offset += ChatFollow.deltaLength)
              update({
                type: 'text',
                id: event.messageId,
                delta: event.delta.slice(offset, offset + ChatFollow.deltaLength),
              });
          } else if (
            event.type === 'TOOL_CALL_START' &&
            event.toolCallId &&
            event.toolCallName &&
            tools.size < ChatFollow.maxTools
          ) {
            const text = event.toolCallName.slice(0, TranscriptProjection.toolNameLength);
            tools.set(event.toolCallId, text);
            update({ type: 'message', message: { id: 'tool:' + event.toolCallId, role: 'tool', text, active: true } });
          } else if (event.type === 'TOOL_CALL_RESULT' && event.toolCallId) {
            const text = tools.get(event.toolCallId);
            if (text) {
              tools.delete(event.toolCallId);
              update({
                type: 'message',
                message: { id: 'tool:' + event.toolCallId, role: 'tool', text, active: false },
              });
            }
          }
          if (event.type !== 'RUN_FINISHED' && event.type !== 'RUN_ERROR') return false;
          update({ type: 'run', running: false });
          return true;
        });
        if (!ready) throw new Error('The host did not provide a chat transcript.');
      } finally {
        clearTimeout(deadline);
      }
      if (idle) await this.waitForChange(threadId, idle, signal);
      else await delay(ChatFollow.retryDelayMs, undefined, { signal }).catch(() => undefined);
    }
  }

  private async waitForChange(threadId: string, previous: BackendThread['state'], signal: AbortSignal): Promise<void> {
    const changed = new AbortController();
    const wake = () => changed.abort();
    this.changes.once(`thread:${threadId}`, wake);
    const listening = AbortSignal.any([signal, AbortSignal.timeout(ChatFollow.refreshMs), changed.signal]);
    try {
      for await (const event of this.backend.threadEvents(listening)) {
        if (event.type === 'snapshot') {
          const current = BackendThreadSchema.shape.state.safeParse(event.states[threadId]);
          if (!current.success || JSON.stringify(current.data) !== JSON.stringify(previous)) return;
        } else if ((event.type === 'state' || event.type === 'gone') && event.id === threadId) return;
      }
    } catch (error) {
      if (!listening.aborted) throw error;
    } finally {
      this.changes.off(`thread:${threadId}`, wake);
    }
  }
}
