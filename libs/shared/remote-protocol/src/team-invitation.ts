import * as z from 'zod';
import { RemoteCapabilityTokenSchema } from './primitives';

export const RemoteVerifiedEmailSchema = z
  .email()
  .max(254)
  .transform((email) => email.toLowerCase());

export const RemoteTeamInviteRequestSchema = z
  .object({
    email: RemoteVerifiedEmailSchema,
    role: z.enum(['viewer', 'operator']),
  })
  .strict();

export const RemoteTeamInviteSchema = RemoteTeamInviteRequestSchema.extend({
  id: z.uuid(),
  state: z.enum(['pending', 'expired', 'accepted', 'revoked']),
  delivery: z.enum(['sending', 'sent', 'failed']),
  expiresAt: z.iso.datetime(),
});

export const RemoteTeamInviteListSchema = z.object({
  available: z.boolean(),
  invitations: z.array(RemoteTeamInviteSchema),
});

export const RemoteTeamInvitePreviewSchema = z.object({
  teamId: z.uuid(),
  team: z.string(),
  role: z.enum(['viewer', 'operator']),
  state: z.enum(['pending', 'accepted']),
});

export const RemoteTeamInviteTokenSchema = z.object({ token: RemoteCapabilityTokenSchema }).strict();

export type RemoteTeamInviteRequest = z.infer<typeof RemoteTeamInviteRequestSchema>;
export type RemoteTeamInvite = z.infer<typeof RemoteTeamInviteSchema>;
export type RemoteTeamInvitePreview = z.infer<typeof RemoteTeamInvitePreviewSchema>;
