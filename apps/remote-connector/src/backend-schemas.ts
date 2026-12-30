import {
  OutcomeKindSchema,
  PROMPT_ACCEPTED_METADATA,
  ThreadStateSchema,
  ThreadSummarySchema,
} from '@pi-kit/protocol';
import { HostRefusalCode, RemoteThreadIdSchema, RemoteTransferOriginSchema } from '@pi-kit/remote-protocol';
import { z } from 'zod';

const ListedThread = ThreadSummarySchema.pick({ cwd: true, title: true, running: true, waiting: true }).extend({
  id: RemoteThreadIdSchema,
  updatedAt: z.number().int().nonnegative(),
});

export const BackendThreadSchema = z.object({
  harness: ThreadSummarySchema.shape.harness,
  cloudAcp: ThreadSummarySchema.shape.cloudAcp,
  transferOrigin: RemoteTransferOriginSchema.optional(),
  state: ThreadStateSchema.pick({ activity: true, run: true, question: true, dialog: true }),
});
export type BackendThread = z.infer<typeof BackendThreadSchema>;

/** ACP sessions require independent authorization for prompts. */
export const localEngineOf = (harness: BackendThread['harness']): 'acp' | undefined =>
  harness && harness.kind !== 'pi' ? harness.kind : undefined;

export const OverviewThreadsSchema = z.array(
  ListedThread.pick({ title: true, running: true, waiting: true }).extend({
    harness: ThreadSummarySchema.shape.harness,
    cloudAcp: ThreadSummarySchema.shape.cloudAcp,
    id: z.string().min(1).max(128),
    cwd: z.string().optional(),
    updatedAt: z.number().optional().catch(undefined),
    state: z
      .object({ dialog: z.object({ id: z.string() }).nullish() })
      .optional()
      .catch(undefined),
    archived: z.boolean().optional(),
  }),
);

export const ArchiveThreadsSchema = z.array(
  ListedThread.pick({ id: true, title: true, updatedAt: true, running: true }),
);
export type ArchiveThread = z.infer<typeof ArchiveThreadsSchema>[number];

export const ActivityThreadsSchema = z.array(
  ListedThread.pick({ id: true, cwd: true, title: true, updatedAt: true }).extend({
    state: ThreadStateSchema.pick({ activity: true, lastRun: true, summary: true }).extend({
      outcome: z.object({ kind: OutcomeKindSchema, at: z.number().int().nonnegative() }).nullable(),
    }),
  }),
);

export const BackendEventSchema = z.object({
  type: z.string(),
  name: z.string().optional(),
  runId: z.string().optional(),
  message: z.string().optional(),
  value: z.unknown().optional(),
  outcome: z.object({ type: z.string() }).optional().catch(undefined),
  messageId: z.string().optional(),
  delta: z.string().optional(),
  toolCallId: z.string().optional(),
  toolCallName: z.string().optional(),
  role: z.string().optional(),
  activityType: z.string().optional(),
  content: z.unknown().optional(),
  messages: z.array(z.unknown()).optional(),
  // What `promptOutcome` reads: the prompt a start shows, and the message the host says it took.
  input: z
    .object({ messages: z.array(z.object({ id: z.string() })) })
    .optional()
    .catch(undefined),
  metadata: z
    .object({ [PROMPT_ACCEPTED_METADATA]: z.union([z.string(), z.literal(false)]).optional() })
    .optional()
    .catch(undefined),
  result: z.object({ aborted: z.boolean() }).optional().catch(undefined),
});
export type BackendEvent = z.infer<typeof BackendEventSchema>;

export const BackendHydrationSchema = z.object({
  messages: z.array(z.unknown()),
  running: z.boolean().optional(),
  view: z.object({ runError: z.object({ code: z.string().optional(), message: z.string() }).optional() }).optional(),
});
export type BackendHydration = z.infer<typeof BackendHydrationSchema>;

export const BackendFailureSchema = z.object({
  message: z.string().max(300),
  code: HostRefusalCode.optional().catch(undefined),
});
