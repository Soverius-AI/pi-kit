import { z } from 'zod';

/** A bounded, local view of a live ACP connection. Public IDs never address native sessions directly. */
export const AcpTaskSchema = z
  .object({
    id: z.string(),
    kind: z.enum(['subagent', 'tool_call', 'terminal']),
    parentId: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    state: z.enum(['launched', 'running', 'waiting', 'idle', 'finished', 'cancelled', 'failed', 'unknown']),
    error: z.string().optional(),
    canCancel: z.boolean(),
    entries: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(['task', 'reply', 'text', 'tool', 'plan', 'message']),
        text: z.string(),
        detail: z.string().optional(),
        status: z.string().optional(),
      }),
    ),
    permissions: z.array(
      z.object({ id: z.string(), title: z.string(), detail: z.string(), choices: z.array(z.string()) }),
    ),
  })
  .meta({ id: 'AcpTask' });
export type AcpTask = z.infer<typeof AcpTaskSchema>;
export const AcpActivitySchema = z
  .object({
    protocolVersion: z.union([z.literal(1), z.literal(2)]).optional(),
    commands: z.array(z.object({ name: z.string(), description: z.string(), hint: z.string().optional() })),
    tasks: z.array(AcpTaskSchema),
  })
  .meta({ id: 'AcpActivity' });
export type AcpActivity = z.infer<typeof AcpActivitySchema>;

export const AcpTaskActionSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('cancel') }).strict(),
    z.object({ type: z.literal('answer'), request: z.string(), choice: z.string().nullable() }).strict(),
  ])
  .meta({ id: 'AcpTaskAction' });
export type AcpTaskAction = z.infer<typeof AcpTaskActionSchema>;
