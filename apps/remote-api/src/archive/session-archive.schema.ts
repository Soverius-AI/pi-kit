import { bigint, foreignKey, index, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from '../database/runtime-privileges';
import { teams } from '../teams/teams.schema';

export const sessionArchive = pgTable(
  'remote_session_archive',
  {
    teamId: uuid('team_id').notNull(),
    hostId: uuid('host_id').notNull(),
    hostName: text('host_name').notNull(),
    threadId: text('thread_id').notNull(),
    title: text('title').notNull(),
    updatedMs: bigint('updated_ms', { mode: 'number' }).notNull(),
    sealed: text('sealed').notNull(),
  },
  (table) => [
    primaryKey({ name: 'remote_session_archive_pkey', columns: [table.teamId, table.hostId, table.threadId] }),
    foreignKey({
      name: 'remote_session_archive_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
    index('remote_session_archive_latest').on(table.teamId, table.updatedMs.desc().nullsFirst()),
  ],
);

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [[sessionArchive, ['select', 'insert', 'update']]];
