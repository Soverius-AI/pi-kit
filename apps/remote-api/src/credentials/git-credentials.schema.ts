import { foreignKey, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { teams } from '../teams/teams.schema';

export const workspaceGitCredentials = pgTable(
  'remote_workspace_git_credential',
  {
    teamId: uuid('team_id').notNull(),
    repository: text('repository').notNull(),
    origin: text('origin').notNull(),
    encrypted: text('encrypted').notNull(),
  },
  (table) => [
    primaryKey({ name: 'remote_workspace_git_credential_pkey', columns: [table.teamId, table.repository] }),
    foreignKey({
      name: 'remote_workspace_git_credential_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
  ],
);
