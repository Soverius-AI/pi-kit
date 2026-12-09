import { pgTable, text } from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from './runtime-privileges';

export const installation = pgTable('remote_installation', {
  name: text('name').primaryKey(),
  value: text('value').notNull(),
});

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [[installation, ['select']]];
