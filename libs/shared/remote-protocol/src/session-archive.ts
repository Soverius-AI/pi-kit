import { z } from 'zod';
import { RemoteThreadIdSchema } from './primitives';

export const ArchivePolicy = z.object({ enabled: z.boolean() }).strict();
export const ArchiveThreadId = RemoteThreadIdSchema;
export const SessionArchiveSnapshot = z
  .object({
    thread: ArchiveThreadId,
    title: z.string().min(1).max(200),
    updatedAt: z.number().int().nonnegative(),
    messages: z
      .array(
        z.looseObject({
          id: z.string().min(1).max(512),
          role: z.enum(['user', 'assistant', 'reasoning', 'tool', 'activity']),
        }),
      )
      .max(2_000),
    truncated: z.boolean(),
  })
  .strict();
export const SessionArchiveListing = z.object({
  enabled: z.boolean(),
  sessions: z
    .array(
      z.object({
        host: z.uuid(),
        hostName: z.string(),
        thread: ArchiveThreadId,
        title: z.string(),
        updatedAt: z.number().int(),
      }),
    )
    .max(100),
});
export type SessionArchiveSnapshot = z.infer<typeof SessionArchiveSnapshot>;
