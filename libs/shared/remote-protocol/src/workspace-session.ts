import * as z from 'zod';

export const REMOTE_WORKSPACE_TIMEOUT_MS = 30_000;

export const RemoteWorkspaceProjectSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/);
const agentId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
export const RemoteWorkspaceSetupSchema = z.object({
  projects: z.array(RemoteWorkspaceProjectSchema).max(16),
  cloneProjects: z.array(RemoteWorkspaceProjectSchema).max(16).optional(),
  cloneOrigin: z.url().optional(),
  acpAgents: z
    .array(z.object({ id: agentId, name: z.string().min(1).max(100) }))
    .max(128)
    .optional(),
  canConfigure: z.literal(true).optional(),
  canAddProjects: z.literal(true).optional(),
  canCreateEmptyProjects: z.literal(true).optional(),
  cloningProject: RemoteWorkspaceProjectSchema.optional(),
  canSetUpLocalModels: z.literal(true).optional(),
  localProviders: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/))
    .max(32)
    .optional(),
});
export const RemoteWorkspaceSelectionSchema = z.object({ project: RemoteWorkspaceProjectSchema }).strict();
export const RemoteWorkspaceTrustSchema = z.object({ trusted: z.literal(true) });
export const RemoteWorkspaceAddProjectSchema = RemoteWorkspaceSelectionSchema.extend({
  empty: z.literal(true).optional(),
});
export const RemoteWorkspaceEngineSchema = RemoteWorkspaceSelectionSchema.extend({ agentId: agentId.optional() });
export const RemoteWorkspaceSessionSchema = RemoteWorkspaceEngineSchema.extend({
  title: z.string().trim().min(1).max(120),
  operationId: z.uuid(),
});
export const RemoteWorkspaceCommandSchema = z.discriminatedUnion('type', [
  RemoteWorkspaceAddProjectSchema.extend({ type: z.literal('workspaceAddProject') }),
  RemoteWorkspaceEngineSchema.extend({ type: z.literal('workspaceCheck') }),
  z.object({ type: z.literal('workspaceCreate'), input: RemoteWorkspaceSessionSchema }).strict(),
]);
export const RemoteWorkspaceCheckSchema = z.object({
  model: z.string().max(200).nullable(),
  issues: z.array(z.string().max(200)).max(16),
});
export const RemoteWorkspaceReceiptSchema = z.object({ thread: z.uuid(), title: z.string().min(1).max(120) });
export const RemoteWorkspaceResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('workspaceProjectAdded'), project: RemoteWorkspaceProjectSchema }),
  z.object({ status: z.literal('workspaceCheck'), check: RemoteWorkspaceCheckSchema }),
  z.object({ status: z.literal('workspaceCreated'), receipt: RemoteWorkspaceReceiptSchema }),
]);

export type RemoteWorkspaceSetup = z.infer<typeof RemoteWorkspaceSetupSchema>;
export type RemoteWorkspaceAddProject = z.infer<typeof RemoteWorkspaceAddProjectSchema>;
export type RemoteWorkspaceCommand = z.infer<typeof RemoteWorkspaceCommandSchema>;
export type RemoteWorkspaceSession = z.infer<typeof RemoteWorkspaceSessionSchema>;
export type RemoteWorkspaceCheck = z.infer<typeof RemoteWorkspaceCheckSchema>;
export type RemoteWorkspaceReceipt = z.infer<typeof RemoteWorkspaceReceiptSchema>;
