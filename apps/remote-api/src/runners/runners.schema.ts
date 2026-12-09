import type { RunnerJobInput, RunnerResult } from '@pi-kit/remote-protocol';
import { sql } from 'drizzle-orm';
import {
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
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from '../database/runtime-privileges';
import { teams } from '../teams/teams.schema';

export const runnerGroups = pgTable(
  'remote_runner_group',
  {
    id: uuid('id').primaryKey(),
    teamId: uuid('team_id').notNull(),
    name: text('name').notNull(),
    mode: text('mode', { enum: ['machine', 'kubernetes'] }).notNull(),
    repositories: text('repositories').array().notNull(),
    concurrency: integer('concurrency').notNull(),
    bootstrapDigest: text('bootstrap_digest'),
    metricsDigest: text('metrics_digest'),
  },
  (table) => [
    foreignKey({
      name: 'remote_runner_group_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
    unique('remote_runner_group_team_id_name_key').on(table.teamId, table.name),
    check('remote_runner_group_mode_check', sql`${table.mode} in ('machine', 'kubernetes')`),
    check('remote_runner_group_concurrency_check', sql`${table.concurrency} between 1 and 20`),
  ],
);

export const runners = pgTable(
  'remote_runner',
  {
    id: uuid('id').primaryKey(),
    groupId: uuid('group_id').notNull(),
    installation: uuid('installation').notNull(),
    name: text('name').notNull(),
    platform: text('platform').notNull(),
    arch: text('arch').notNull(),
    labels: text('labels').array().notNull().default([]),
    version: text('version').notNull(),
    digest: text('digest').notNull().unique('remote_runner_digest_key'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastSeen: timestamp('last_seen', { withTimezone: true }),
    draining: boolean('draining').notNull().default(false),
    revoked: boolean('revoked').notNull().default(false),
  },
  (table) => [
    foreignKey({
      name: 'remote_runner_group_id_fkey',
      columns: [table.groupId],
      foreignColumns: [runnerGroups.id],
    }).onDelete('cascade'),
    unique('remote_runner_group_id_installation_key').on(table.groupId, table.installation),
  ],
);

export const runnerEnrollments = pgTable(
  'remote_runner_enrollment',
  {
    digest: text('digest').primaryKey(),
    groupId: uuid('group_id').notNull(),
    name: text('name').notNull(),
    platform: text('platform').notNull(),
    arch: text('arch').notNull(),
    labels: text('labels').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    runnerId: uuid('runner_id'),
  },
  (table) => [
    foreignKey({
      name: 'remote_runner_enrollment_group_id_fkey',
      columns: [table.groupId],
      foreignColumns: [runnerGroups.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'remote_runner_enrollment_runner_id_fkey',
      columns: [table.runnerId],
      foreignColumns: [runners.id],
    }),
  ],
);

export const runnerJobs = pgTable(
  'remote_runner_job',
  {
    id: uuid('id').primaryKey(),
    groupId: uuid('group_id').notNull(),
    requester: text('requester').notNull(),
    requestId: uuid('request_id').notNull(),
    spec: jsonb('spec').$type<RunnerJobInput>().notNull(),
    state: text('state', { enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] })
      .notNull()
      .default('queued'),
    attempt: integer('attempt').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    result: jsonb('result').$type<Omit<RunnerResult, 'usage'>>(),
    publishClaim: uuid('publish_claim'),
    publishClaimedAt: timestamp('publish_claimed_at', { withTimezone: true }),
    pullRequest: text('pull_request'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedBy: text('approved_by'),
  },
  (table) => [
    foreignKey({
      name: 'remote_runner_job_group_id_fkey',
      columns: [table.groupId],
      foreignColumns: [runnerGroups.id],
    }).onDelete('cascade'),
    unique('remote_runner_job_group_id_request_id_key').on(table.groupId, table.requestId),
    check(
      'remote_runner_job_state_check',
      sql`${table.state} in ('queued', 'running', 'succeeded', 'failed', 'cancelled')`,
    ),
    index('remote_runner_job_queue').on(table.groupId, table.state, table.createdAt, table.id),
  ],
);

export const runnerAttempts = pgTable(
  'remote_runner_attempt',
  {
    jobId: uuid('job_id').notNull(),
    number: integer('number').notNull(),
    runnerId: uuid('runner_id').notNull(),
    state: text('state', { enum: ['running', 'lost', 'released', 'succeeded', 'failed', 'cancelled'] })
      .notNull()
      .default('running'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }).notNull(),
    deadline: timestamp('deadline', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ name: 'remote_runner_attempt_pkey', columns: [table.jobId, table.number] }),
    foreignKey({
      name: 'remote_runner_attempt_job_id_fkey',
      columns: [table.jobId],
      foreignColumns: [runnerJobs.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'remote_runner_attempt_runner_id_fkey',
      columns: [table.runnerId],
      foreignColumns: [runners.id],
    }),
    check(
      'remote_runner_attempt_state_check',
      sql`${table.state} in ('running', 'lost', 'released', 'succeeded', 'failed', 'cancelled')`,
    ),
    index('remote_runner_attempt_active')
      .on(table.runnerId, table.leaseUntil)
      .where(sql`${table.state} = 'running'`),
  ],
);

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [
  [runnerGroups, ['select', 'insert', 'update']],
  [runners, ['select', 'insert', 'update']],
  [runnerJobs, ['select', 'insert', 'update']],
  [runnerAttempts, ['select', 'insert', 'update']],
];
