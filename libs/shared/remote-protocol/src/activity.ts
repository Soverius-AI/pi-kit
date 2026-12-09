import * as z from 'zod';
import { RemoteThreadSchema } from './hosts-overview';

export const REMOTE_ACTIVITY_LIMIT = 100;
export const RemoteActivityDaysSchema = z.union([z.literal(7), z.literal(30)]);
export const RemoteActivityRequestSchema = z
  .object({
    type: z.literal('sessionActivity'),
    days: RemoteActivityDaysSchema,
  })
  .strict();

const RemoteSessionActivitySchema = RemoteThreadSchema.extend({
  project: z.string().min(1).max(100),
  updatedAt: z.number().int().nonnegative(),
  lastRun: z.enum(['finished', 'error', 'aborted']).nullable(),
  summary: z.string().max(240).optional(),
  outcome: z
    .object({
      kind: z.enum(['committed', 'pr', 'merged']),
      at: z.number().int().nonnegative(),
    })
    .optional(),
});

const RemoteActivityReadySchema = z.object({
  status: z.literal('ready'),
  sessions: z.array(RemoteSessionActivitySchema).max(REMOTE_ACTIVITY_LIMIT),
  truncated: z.boolean(),
});

export const RemoteSessionActivityResultSchema = z.discriminatedUnion('status', [
  RemoteActivityReadySchema,
  z.object({ status: z.literal('offline') }),
  z.object({ status: z.literal('unsupported') }),
  z.object({ status: z.literal('unavailable') }),
]);

export const RemoteActivityReplySchema = z.object({
  status: z.literal('sessionActivity'),
  report: RemoteActivityReadySchema,
});

export type RemoteActivityDays = z.infer<typeof RemoteActivityDaysSchema>;
export type RemoteSessionActivity = z.infer<typeof RemoteSessionActivitySchema>;
export type RemoteSessionActivityResult = z.infer<typeof RemoteSessionActivityResultSchema>;
