import type { Message, UserMessage } from '@ag-ui/core';

export const isTurn = (message: Message): message is UserMessage => message.role === 'user' && !message.subagentRunId;

/** The text of a user or assistant message that another engine can take over. */
export function portableText(message: Message): string {
  if (message.role !== 'assistant' && message.role !== 'user') return '';
  return typeof message.content === 'string'
    ? message.content
    : (message.content?.map((part) => (part.type === 'text' ? part.text : '')).join('\n') ?? '');
}

export function turnTime(message: Message): string | undefined {
  const time = message.metadata?.['piKitTurnAt'];
  return typeof time === 'string' && Number.isFinite(Date.parse(time)) ? time : undefined;
}

/** Selecting a saved path and finishing a run must leave the sidebar in the same state. */
export function transcriptFacts(messages: readonly Message[]) {
  const first = messages.find((m) => m.role === 'user')?.content;
  let lastReply: string | undefined;
  let messageCount = 0;
  for (const message of messages) {
    if (message.role === 'user' || message.role === 'assistant') messageCount++;
    if (message.role === 'assistant' && message.content) lastReply = message.content;
  }
  return {
    logMtime: null,
    messageCount,
    preview: typeof first === 'string' ? first.slice(0, 200) : undefined,
    lastLine: typeof lastReply === 'string' ? lastReply.trim().split('\n', 1)[0].slice(0, 200) : null,
  };
}
