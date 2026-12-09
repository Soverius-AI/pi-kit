import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from '../database/runtime-privileges';

export const browserSessions = pgTable(
  'remote_browser_session',
  {
    tokenDigest: text('token_digest').primaryKey(),
    subject: text('subject').notNull(),
    claims: jsonb('claims').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    check('remote_browser_session_token_digest_check', sql`${table.tokenDigest} ~ '^[0-9a-f]{64}$'`),
    check('remote_browser_session_subject_check', sql`length(${table.subject}) between 1 and 255`),
    index('remote_browser_session_expiry').on(table.expiresAt),
  ],
);

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [[browserSessions, ['select', 'insert', 'delete']]];
