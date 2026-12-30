import { type BaseEvent, EventType, type Message, type RunAgentInput } from '@ag-ui/core';
import { type PiDialogRequest, PROMPT_ACCEPTED_METADATA } from '@pi-kit/protocol';
import type { DialogAnswer } from '../pi/ui-bridge';

/** The message a run prompts pi with: the newest one, if the user wrote it. */
export function newestUserMessage(messages: Message[]): Extract<Message, { role: 'user' }> | undefined {
  const last = messages.at(-1);
  return last?.role === 'user' ? last : undefined;
}

/** `forwardedProps.followTurn`: the run attaches to a turn pi started by itself instead of prompting. */
export function isFollowRun(props: unknown): boolean {
  return (props as { followTurn?: unknown } | undefined)?.followTurn === true;
}

/** `forwardedProps.streamingBehavior`: how an input that arrives while pi is running is queued. */
export function streamingBehavior(input: Pick<RunAgentInput, 'forwardedProps'>): 'steer' | 'followUp' | undefined {
  const value = (input.forwardedProps as { streamingBehavior?: unknown } | undefined)?.streamingBehavior;
  return value === 'steer' || value === 'followUp' ? value : undefined;
}

/** A resume payload as the renderer sends it: `{ confirmed }` for confirm, `{ value }` for the others. */
export function toAnswer(payload: unknown, request?: PiDialogRequest): DialogAnswer {
  const p = (payload ?? {}) as { confirmed?: unknown; value?: unknown };
  const confirmed = typeof payload === 'boolean' ? payload : p.confirmed;
  const value = typeof payload === 'string' ? payload : p.value;
  if ((!request || request.method === 'confirm') && typeof confirmed === 'boolean')
    return { status: 'resolved', confirmed };
  if ((!request || request.method !== 'confirm') && typeof value === 'string') {
    if (request?.method === 'select' && !request.options?.includes(value))
      throw new Error('Select an available option.');
    return { status: 'resolved', value };
  }
  throw new Error('The resume payload does not answer this dialog.');
}

/** The stored `RUN_STARTED` carries the prompt, because a connecting client has not got the user's message otherwise. */
export function withInput(event: BaseEvent, input: RunAgentInput) {
  const prompt = input.resume?.length ? undefined : newestUserMessage(input.messages);
  return {
    ...event,
    input: {
      threadId: input.threadId,
      runId: input.runId,
      messages: prompt ? [prompt] : [],
      state: {},
      tools: [],
      context: [],
      forwardedProps: {},
    },
  };
}

/**
 * The receipt for a prompt: the event that makes the user's message part of the conversation names it. `false` is for
 * a start that only shows the prompt, so that no client takes it for the receipt.
 */
export function withReceipt<E extends BaseEvent>(event: E, messageId: string | false): E {
  return { ...event, metadata: { ...event.metadata, [PROMPT_ACCEPTED_METADATA]: messageId } };
}

/** Pi's stored start shows the prompt before pi has taken it. The receipt follows once pi holds the message. */
export function withPendingInput(event: BaseEvent, input: RunAgentInput): BaseEvent {
  const start = withInput(event, input);
  return start.input.messages.length ? withReceipt(start, false) : start;
}

/** Pi takes an ordinary prompt without an event that a client needs, so its receipt travels alone. */
export function promptAccepted(messageId: string): BaseEvent {
  return withReceipt({ type: EventType.CUSTOM, name: 'pi.accepted', value: {} } as BaseEvent, messageId);
}
