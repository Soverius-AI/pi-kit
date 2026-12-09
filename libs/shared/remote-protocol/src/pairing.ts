import * as z from 'zod';
import { RemoteCapabilityTokenSchema } from './primitives';

export const RemotePairingSchema = z.object({ code: RemoteCapabilityTokenSchema }).strict();
export const RemoteSessionSchema = z.object({
  token: RemoteCapabilityTokenSchema,
  expiresAt: z.number().int().positive(),
});

export const REMOTE_MOBILE_CALLBACK = 'ai.soverius.pikit.remote:/auth';
export const RemoteMobileTokenSchema = z.string().regex(/^mobile_[A-Za-z0-9_-]{43}$/);
export const REMOTE_MOBILE_RENEW_WINDOW_MS = 5 * 60_000;
export const RemoteMobileRenewalSchema = z.object({ expiresAt: z.number().int().positive() });
export const RemoteMobileSessionSchema = RemoteSessionSchema.extend({
  token: RemoteMobileTokenSchema,
  renewUntil: z.number().int().positive().optional(),
});

export const RemoteBrowserSessionSchema = z.object({
  signInEnabled: z.boolean(),
  signInOrigin: z.url().optional(),
  registrationEnabled: z.boolean().optional(),
  accountSecurityUrl: z.url({ protocol: /^https$/ }).optional(),
  privacyUrl: z.url({ protocol: /^https$/ }).optional(),
  expiresAt: z.number().int().positive().nullable(),
});

export type RemoteSession = z.infer<typeof RemoteSessionSchema>;
