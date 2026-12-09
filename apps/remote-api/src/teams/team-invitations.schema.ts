import { sql } from 'drizzle-orm';
import { check, foreignKey, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from '../database/runtime-privileges';
import { teams } from './teams.schema';

export const teamInvitations = pgTable(
  'remote_team_invitation',
  {
    id: uuid('id').primaryKey(),
    teamId: uuid('team_id').notNull(),
    email: text('email').notNull(),
    role: text('role', { enum: ['viewer', 'operator'] }).notNull(),
    tokenDigest: text('token_digest').notNull().unique('remote_team_invitation_token_digest_key'),
    inviter: text('inviter').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    state: text('state', { enum: ['pending', 'accepted', 'revoked'] }).notNull(),
    delivery: text('delivery', { enum: ['sending', 'sent', 'failed'] }).notNull(),
    acceptedSubject: text('accepted_subject'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'remote_team_invitation_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
    unique('remote_team_invitation_team_id_email_key').on(table.teamId, table.email),
    check('remote_team_invitation_role_check', sql`${table.role} in ('viewer', 'operator')`),
    check('remote_team_invitation_state_check', sql`${table.state} in ('pending', 'accepted', 'revoked')`),
    check('remote_team_invitation_delivery_check', sql`${table.delivery} in ('sending', 'sent', 'failed')`),
  ],
);

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [[teamInvitations, ['select', 'insert', 'update']]];
