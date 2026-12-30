import type { Message, RunAgentInput, UserMessage } from '@ag-ui/client';
import { messagesSnapshot } from '@pi-kit/pi-adapter';
import { ConflictException } from '@nestjs/common';
import { BranchIntentSchema, type BranchIntent, isProxiedMcpRun, TreeEntryIdSchema } from '@pi-kit/protocol';
import { isFollowRun, newestUserMessage, streamingBehavior } from './run-input';

// Remote clients still send just the Pi turn ID. Their revision is captured under the thread gate.
export type BranchRequest = { intent: BranchIntent; user: UserMessage } | { legacyTurnId: string };

/** Parse either request before any routing that could bypass the run lock. */
export function branchRequest(input: RunAgentInput): BranchRequest | undefined {
  const props = input.forwardedProps as Record<string, unknown> | undefined;
  const intent = props?.piKitBranch;
  const legacy = props?.piKitBranchFrom;
  if (intent === undefined && legacy === undefined) return;

  const user = newestUserMessage(input.messages);
  if (
    !user ||
    user.subagentRunId ||
    input.resume?.length ||
    streamingBehavior(input) ||
    isFollowRun(props) ||
    isProxiedMcpRun(props) ||
    (intent !== undefined && legacy !== undefined)
  )
    throw new ConflictException('Branching requires a new, unqueued user prompt and a valid target.');

  if (legacy !== undefined) {
    const target = TreeEntryIdSchema.safeParse(legacy);
    if (!target.success) throw new ConflictException('Invalid Pi branch target.');
    return { legacyTurnId: target.data };
  }
  const parsed = BranchIntentSchema.safeParse(intent);
  if (!parsed.success) throw new ConflictException('Invalid branch target.');
  return { intent: parsed.data, user };
}

// The composer clears its draft only for the snapshot that acknowledges this exact prompt.
export function branchSnapshot(prefix: Message[], user: UserMessage) {
  return { ...messagesSnapshot([...prefix, user]), metadata: { piKitBranchMessage: user.id } };
}

/** Event adapters await this confirmation after emitting their accepted RUN_STARTED. */
export function branchCommit() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const committed = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  // An early admission error can occur before an adapter starts waiting.
  void committed.catch(() => undefined);
  return { committed, resolve, reject };
}
