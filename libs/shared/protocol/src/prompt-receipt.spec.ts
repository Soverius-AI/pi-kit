import { describe, expect, it } from 'vitest';
import { PROMPT_ACCEPTED_METADATA, promptOutcome } from './prompt-receipt';

const shown = { messages: [{ id: 'm1', role: 'user', content: 'hello' }] };
const named = (message: string | false) => ({ [PROMPT_ACCEPTED_METADATA]: message });

describe('promptOutcome', () => {
  it.each([
    { name: 'a start that names the message', event: { type: 'RUN_STARTED', input: shown, metadata: named('m1') } },
    { name: 'a transcript that names the message', event: { type: 'MESSAGES_SNAPSHOT', metadata: named('m1') } },
    { name: 'a receipt of its own', event: { type: 'CUSTOM', name: 'pi.accepted', metadata: named('m1') } },
    { name: 'the start of a host from before receipts', event: { type: 'RUN_STARTED', input: shown } },
    { name: 'a run that finished', event: { type: 'RUN_FINISHED', outcome: { type: 'success' } } },
    { name: 'a run that waits for an answer', event: { type: 'RUN_FINISHED', outcome: { type: 'interrupt' } } },
  ])('takes $name as accepted', ({ event }) => {
    expect(promptOutcome(event, 'm1')).toBe('accepted');
  });

  it.each([
    { name: 'a run error', event: { type: 'RUN_ERROR', message: 'no API key' } },
    { name: 'a stopped run', event: { type: 'RUN_FINISHED', result: { aborted: true } } },
    { name: 'a cancelled run', event: { type: 'RUN_FINISHED', outcome: { type: 'cancelled' } } },
  ])('takes $name as refused', ({ event }) => {
    expect(promptOutcome(event, 'm1')).toBe('refused');
  });

  it.each([
    {
      name: 'a start that only shows the prompt',
      event: { type: 'RUN_STARTED', input: shown, metadata: named(false) },
    },
    { name: 'a bare start', event: { type: 'RUN_STARTED' } },
    { name: 'a start that shows another message', event: { type: 'RUN_STARTED', input: { messages: [{ id: 'm0' }] } } },
    { name: 'a receipt for another message', event: { type: 'CUSTOM', metadata: named('m0') } },
    { name: 'a transcript without a receipt', event: { type: 'MESSAGES_SNAPSHOT', messages: shown.messages } },
    { name: 'an extension note', event: { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'user' } },
    { name: 'output of the agent', event: { type: 'TEXT_MESSAGE_START', messageId: 'a1', role: 'assistant' } },
  ])('reads nothing from $name', ({ event }) => {
    expect(promptOutcome(event, 'm1')).toBeUndefined();
  });
});
