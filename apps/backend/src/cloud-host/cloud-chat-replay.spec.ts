import { type BaseEvent, EventType, type Message } from '@ag-ui/core';
import { describe, expect, it } from 'vitest';
import type { PiAgentRunner } from '../agui/pi-agent-runner';
import { hydrateThread } from '../agui/thread-hydration';
import { CloudChatReplay } from './cloud-chat-replay';

describe('CloudChatReplay', () => {
  const projections: unknown[] = [];
  const replay = new CloudChatReplay({
    useReplayProjection: (projection: unknown) => void projections.push(projection),
  } as unknown as PiAgentRunner);
  const messages: Message[] = [
    { id: 'u1', role: 'user', content: 'x'.repeat(9000) },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Done.',
      toolCalls: [{ id: 't1', type: 'function', function: { name: 'bash', arguments: '{"command":"ls"}' } }],
    },
    { id: 'r1', role: 'tool', toolCallId: 't1', content: 'README.md' },
  ];

  it('registers itself for the replays the connector asks for', () => {
    expect(projections).toEqual([replay]);
    expect(replay.header).toBe('x-pi-kit-cloud-chat');
  });

  it('hands a hydration over as its recent messages without tool input or output, and the run error only', () => {
    const hydration = hydrateThread([]);
    hydration.messages = messages;
    hydration.view.runError = { message: 'The model refused.' } as (typeof hydration)['view']['runError'];
    expect(replay.hydration(hydration)).toEqual({
      messages: [
        { id: 'u1', role: 'user', content: 'x'.repeat(8000) },
        {
          id: 'a1',
          role: 'assistant',
          content: 'Done.',
          toolCalls: [{ id: 't1', type: 'function', function: { name: 'bash', arguments: '' } }],
        },
        { id: 'r1', role: 'tool', toolCallId: 't1', content: '' },
      ],
      view: { runError: { message: 'The model refused.' } },
    });
  });

  it('shortens a messages snapshot the same way and leaves every other event as it is', () => {
    const delta = { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'a1', delta: 'Done.' } as BaseEvent;
    expect(replay.event(delta)).toBe(delta);
    expect(replay.event({ type: EventType.MESSAGES_SNAPSHOT, messages } as BaseEvent)).toMatchObject({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [{ content: 'x'.repeat(8000) }, { toolCalls: [{ function: { arguments: '' } }] }, { content: '' }],
    });
  });
});
