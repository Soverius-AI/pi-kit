import { z } from 'zod';
import { RemoteThreadIdSchema } from './primitives';

const requestId = z.uuid();
export const WorkbenchRequestSchema = z
  .object({
    type: z.literal('workbench'),
    id: requestId,
    method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']),
    path: z.string().max(4096),
    body: z.unknown().optional(),
  })
  .strict();

export const WorkbenchRunSchema = z
  .object({
    threadId: RemoteThreadIdSchema,
    runId: z.uuid(),
  })
  .passthrough();

export const WorkbenchCancelSchema = z.object({ type: z.literal('workbenchCancel'), id: requestId }).strict();
export const WorkbenchReplySchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('workbenchHeaders'),
      id: requestId,
      status: z.number().int().min(200).max(599),
      contentType: z.enum(['application/json', 'application/x-ndjson', 'text/event-stream', 'text/plain']),
    })
    .strict(),
  z.object({ type: z.literal('workbenchChunk'), id: requestId, data: z.base64().max(32768) }).strict(),
  z.object({ type: z.literal('workbenchEnd'), id: requestId, failed: z.literal(true).optional() }).strict(),
]);

export type WorkbenchRequest = z.infer<typeof WorkbenchRequestSchema>;
export type WorkbenchReply = z.infer<typeof WorkbenchReplySchema>;
