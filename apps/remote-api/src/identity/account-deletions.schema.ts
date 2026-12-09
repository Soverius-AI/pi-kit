import { sql } from 'drizzle-orm';
import { check, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from '../database/runtime-privileges';

export const accountDeletions = pgTable(
  'remote_account_deletion',
  {
    subject: text('subject').primaryKey(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('remote_account_deletion_subject_check', sql`length(${table.subject}) between 1 and 255`)],
);

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [[accountDeletions, ['select', 'delete']]];
