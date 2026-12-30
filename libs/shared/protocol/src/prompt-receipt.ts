/**
 * Event metadata by which a host says that it took a prompt. The event that makes the user's message part of the
 * conversation names the message. A `RUN_STARTED` that shows the prompt before the engine has taken it carries `false`.
 */
export const PROMPT_ACCEPTED_METADATA = 'piKitAccepted';

/** The fields of a run event that say something about its prompt, whoever parsed the event. */
export interface PromptRunEvent {
  type: string;
  metadata?: Record<string, unknown>;
  input?: unknown;
  outcome?: unknown;
  result?: unknown;
}

/**
 * What one event of a prompt's run says about the message: the host took it, the run ended without it, or nothing.
 * The first answer of a stream counts, because a run that fails after the host took the message did not refuse it.
 */
export function promptOutcome(event: PromptRunEvent, messageId: string): 'accepted' | 'refused' | undefined {
  const accepted = event.metadata?.[PROMPT_ACCEPTED_METADATA];
  if (accepted === messageId) return 'accepted';
  if (event.type === 'RUN_STARTED') {
    // A host from before receipts takes the prompt with the start that shows it.
    const shown = (event.input as { messages?: { id?: unknown }[] } | undefined)?.messages;
    return accepted === undefined && shown?.some((message) => message.id === messageId) ? 'accepted' : undefined;
  }
  if (event.type === 'RUN_ERROR') return 'refused';
  if (event.type !== 'RUN_FINISHED') return undefined;
  const stopped =
    (event.result as { aborted?: unknown } | undefined)?.aborted === true ||
    (event.outcome as { type?: unknown } | undefined)?.type === 'cancelled';
  return stopped ? 'refused' : 'accepted';
}
