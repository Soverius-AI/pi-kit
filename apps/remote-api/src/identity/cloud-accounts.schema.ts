import { sql } from 'drizzle-orm';
import { check, pgTable, text } from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from '../database/runtime-privileges';

export const cloudAccounts = pgTable(
  'remote_cloud_account',
  {
    subject: text('subject').primaryKey(),
    email: text('email').notNull().unique('remote_cloud_account_email_key'),
    displayName: text('display_name'),
    locale: text('locale', { enum: ['en', 'de'] }),
  },
  (table) => [
    check('remote_cloud_account_email_check', sql`${table.email} = lower(${table.email})`),
    check('remote_cloud_account_locale_check', sql`${table.locale} in ('en', 'de')`),
  ],
);

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [[cloudAccounts, ['select', 'insert', 'update']]];
