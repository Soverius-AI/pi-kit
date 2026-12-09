import * as z from 'zod';
import { RemoteTeamIdSchema } from './primitives';
import { RemoteNameSchema } from './teams-policy';

export const DELETED_ACCOUNT_SUBJECT = 'deleted-account';
export const ACCOUNT_DELETION_SIGN_IN_WINDOW_MS = 5 * 60_000;

export const AccountDeletionPreviewSchema = z.object({
  email: z.email(),
  teams: z.array(
    z.object({
      id: RemoteTeamIdSchema,
      name: RemoteNameSchema,
      otherMembers: z.number().int().nonnegative(),
      computers: z.number().int().nonnegative(),
    }),
  ),
  memberships: z.number().int().nonnegative(),
  identity: z.enum(['deleted', 'kept']),
  signIn: z.enum(['recent', 'required']),
});

export const AccountDeletionRequestSchema = z
  .object({
    email: z.string().trim().min(1).max(254),
    teams: z.array(RemoteTeamIdSchema).max(50),
  })
  .strict();

export const AccountDeletionResultSchema = z.object({ identity: z.enum(['deleted', 'pending', 'kept']) });

export type AccountDeletionPreview = z.infer<typeof AccountDeletionPreviewSchema>;
export type AccountDeletionRequest = z.infer<typeof AccountDeletionRequestSchema>;
export type AccountDeletionResult = z.infer<typeof AccountDeletionResultSchema>;
