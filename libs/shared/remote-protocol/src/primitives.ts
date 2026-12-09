import * as z from 'zod';

export const RemoteDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const RemoteCapabilityTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const RemoteTeamIdSchema = z.uuid();
export const RemoteThreadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
