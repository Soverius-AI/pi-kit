import * as z from 'zod';
import { RemoteWorkspaceProjectSchema, RemoteWorkspaceResultSchema } from './workspace-session';

export const WorkspaceGitRepositorySchema = z
  .string()
  .trim()
  .max(220)
  .regex(/^(?:https:\/\/github\.com\/)?[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}\/?$/i)
  .transform((value) =>
    value
      .replace(/^https:\/\/github\.com\//i, '')
      .replace(/\/$/, '')
      .replace(/\.git$/i, '')
      .toLowerCase(),
  )
  .refine((value) => !/(?:\/\.{0,2}|\.git)$/.test(value));

export const DEFAULT_WORKSPACE_GIT_ORIGIN = 'https://github.com';
const WorkspaceGitToken = z.string().regex(/^github_pat_[A-Za-z0-9_]{20,250}$/);

export const WorkspaceRepositoryTokenInputSchema = z
  .object({ repository: WorkspaceGitRepositorySchema, token: WorkspaceGitToken })
  .strict();
export const WorkspaceRepositoryTokensSchema = z.array(
  z.object({ repository: WorkspaceGitRepositorySchema, origin: z.url() }),
);
export type WorkspaceRepositoryTokenInput = z.infer<typeof WorkspaceRepositoryTokenInputSchema>;

export const WorkspaceCloneIdSchema = z
  .object({ project: RemoteWorkspaceProjectSchema, operationId: z.uuid() })
  .strict();
export const WorkspaceCloneInputSchema = WorkspaceCloneIdSchema.extend({
  repository: WorkspaceGitRepositorySchema,
  token: WorkspaceGitToken.optional(),
});
export const WorkspaceCloneRequestSchema = WorkspaceCloneInputSchema.extend({
  useSavedToken: z.literal(true).optional(),
}).refine((input) => !(input.token && input.useSavedToken));
export const WorkspaceCloneCommandSchema = z.discriminatedUnion('type', [
  z
    .object({ type: z.literal('workspaceClone'), input: WorkspaceCloneInputSchema, origin: z.url().optional() })
    .strict(),
  z.object({ type: z.literal('workspaceCloneStatus'), input: WorkspaceCloneIdSchema }).strict(),
]);
export const WorkspaceCloneStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('cloning') }),
  z.object({ state: z.literal('ready') }),
  z.object({ state: z.literal('failed'), message: z.string().max(200) }),
  z.object({ state: z.literal('unknown') }),
]);
export const WorkspaceCloneReplySchema = z.object({
  status: z.literal('workspaceCloneState'),
  progress: WorkspaceCloneStateSchema,
});
export const WorkspaceCommandReplySchema = z.union([WorkspaceCloneReplySchema, RemoteWorkspaceResultSchema]);
export type WorkspaceCloneInput = z.infer<typeof WorkspaceCloneInputSchema>;
export type WorkspaceCloneRequest = z.infer<typeof WorkspaceCloneRequestSchema>;
export type WorkspaceCloneId = z.infer<typeof WorkspaceCloneIdSchema>;
export type WorkspaceCloneCommand = z.infer<typeof WorkspaceCloneCommandSchema>;
export type WorkspaceCloneState = z.infer<typeof WorkspaceCloneStateSchema>;
