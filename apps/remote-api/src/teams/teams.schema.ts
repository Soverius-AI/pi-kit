import type { RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from '../database/runtime-privileges';

export const teams = pgTable('remote_team', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  requiredSkills: text('required_skills').array().notNull().default([]),
  hostPolicy: jsonb('host_policy').$type<Record<string, unknown>>().notNull().default({}),
  hostPolicyRevision: integer('host_policy_revision').notNull().default(1),
  requiredSkillInstalls: jsonb('required_skill_installs').$type<RemoteSkillInstall[]>().notNull().default([]),
  archiveSessions: boolean('archive_sessions').notNull().default(false),
});

export const teamMembers = pgTable(
  'remote_team_member',
  {
    teamId: uuid('team_id').notNull(),
    subject: text('subject').notNull(),
    role: text('role', { enum: ['owner', 'operator', 'viewer'] }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'remote_team_member_pkey', columns: [table.teamId, table.subject] }),
    foreignKey({
      name: 'remote_team_member_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
    check('remote_team_member_role_check', sql`${table.role} in ('owner', 'operator', 'viewer')`),
    index('remote_team_member_subject').on(table.subject),
    uniqueIndex('remote_team_single_owner')
      .on(table.teamId)
      .where(sql`${table.role} = 'owner'`),
  ],
);

export const teamHosts = pgTable(
  'remote_team_host',
  {
    id: uuid('id').primaryKey(),
    teamId: uuid('team_id').notNull(),
    name: text('name').notNull(),
    keyDigest: text('key_digest').notNull().unique('remote_team_host_key_digest_key'),
    appliedPolicyRevision: integer('applied_policy_revision'),
    policyConfirmedAt: timestamp('policy_confirmed_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'remote_team_host_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
    index('remote_team_host_team').on(table.teamId),
  ],
);

export const teamKeys = pgTable(
  'remote_team_key',
  {
    teamId: uuid('team_id').notNull(),
    provider: text('provider').notNull(),
    encrypted: text('encrypted').notNull(),
  },
  (table) => [
    primaryKey({ name: 'remote_team_key_pkey', columns: [table.teamId, table.provider] }),
    foreignKey({
      name: 'remote_team_key_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
  ],
);

export const teamAudit = pgTable(
  'remote_team_audit',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity({ name: 'remote_team_audit_id_seq' }),
    teamId: uuid('team_id').notNull(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    target: text('target').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'remote_team_audit_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
    index('remote_team_audit_team_id').on(table.teamId, table.id.desc().nullsFirst()),
    index('remote_team_audit_handover')
      .on(table.teamId, table.id.desc().nullsFirst())
      .where(sql`${table.action} in ('owner.transferred', 'owner.recovered')`),
  ],
);

export const teamDeletions = pgTable('remote_team_deletion', {
  teamId: uuid('team_id').primaryKey(),
  actor: text('actor').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
});

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [
  [teams, ['select', 'insert', 'update']],
  [teamAudit, ['select', 'insert']],
  [teamDeletions, ['select']],
];
