import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { RuntimePrivilegeLimits } from '../database/runtime-privileges';
import { teams } from '../teams/teams.schema';

export const usageOperations = pgTable(
  'remote_usage_operation',
  {
    id: uuid('id').primaryKey(),
    teamId: uuid('team_id').notNull(),
    source: text('source', { enum: ['interactive', 'runner', 'local'] }).notNull(),
    actor: text('actor').notNull(),
    executor: text('executor').notNull(),
    project: text('project').notNull(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }).notNull(),
    hostId: uuid('host_id'),
    threadId: text('thread_id'),
    operationId: uuid('operation_id'),
    jobId: uuid('job_id'),
    attempt: integer('attempt'),
  },
  (table) => [
    foreignKey({
      name: 'remote_usage_operation_team_id_fkey',
      columns: [table.teamId],
      foreignColumns: [teams.id],
    }).onDelete('cascade'),
    unique('remote_usage_operation_host_id_thread_id_operation_id_key').on(
      table.hostId,
      table.threadId,
      table.operationId,
    ),
    unique('remote_usage_operation_job_id_attempt_key').on(table.jobId, table.attempt),
    uniqueIndex('remote_usage_local_run')
      .on(table.teamId, table.operationId)
      .where(sql`${table.source} = 'local'`),
    check('remote_usage_operation_source_check', sql`${table.source} in ('interactive', 'runner', 'local')`),
    check(
      'remote_usage_operation_check',
      sql`(${table.source} = 'interactive' and ${table.hostId} is not null and ${table.threadId} is not null
        and ${table.operationId} is not null and ${table.jobId} is null and ${table.attempt} is null)
      or (${table.source} = 'local' and ${table.hostId} is not null and ${table.threadId} is null
        and ${table.operationId} is not null and ${table.jobId} is null and ${table.attempt} is null)
      or (${table.source} = 'runner' and ${table.jobId} is not null and ${table.attempt} is not null
        and ${table.hostId} is null and ${table.threadId} is null and ${table.operationId} is null)`,
    ),
    index('remote_usage_operation_team').on(table.teamId, table.dispatchedAt),
    index('remote_usage_operation_actor').on(table.teamId, table.actor, table.dispatchedAt),
  ],
);

export const usageReports = pgTable(
  'remote_usage_report',
  {
    operation: uuid('operation').primaryKey(),
    status: text('status', { enum: ['measured', 'unavailable', 'released'] }).notNull(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: 'remote_usage_report_operation_fkey',
      columns: [table.operation],
      foreignColumns: [usageOperations.id],
    }).onDelete('cascade'),
    check('remote_usage_report_status_check', sql`${table.status} in ('measured', 'unavailable', 'released')`),
  ],
);

export const usageLines = pgTable(
  'remote_usage_line',
  {
    operation: uuid('operation').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    requests: bigint('requests', { mode: 'number' }).notNull(),
    input: bigint('input', { mode: 'number' }).notNull(),
    output: bigint('output', { mode: 'number' }).notNull(),
    cacheRead: bigint('cache_read', { mode: 'number' }).notNull(),
    cacheWrite: bigint('cache_write', { mode: 'number' }).notNull(),
    costState: text('cost_state', { enum: ['estimated', 'zero', 'unknown'] }).notNull(),
    costUsd: numeric('cost_usd'),
  },
  (table) => [
    primaryKey({ name: 'remote_usage_line_pkey', columns: [table.operation, table.provider, table.model] }),
    foreignKey({
      name: 'remote_usage_line_operation_fkey',
      columns: [table.operation],
      foreignColumns: [usageReports.operation],
    }).onDelete('cascade'),
    check('remote_usage_line_requests_check', sql`${table.requests} >= 0`),
    check('remote_usage_line_input_check', sql`${table.input} >= 0`),
    check('remote_usage_line_output_check', sql`${table.output} >= 0`),
    check('remote_usage_line_cache_read_check', sql`${table.cacheRead} >= 0`),
    check('remote_usage_line_cache_write_check', sql`${table.cacheWrite} >= 0`),
    check('remote_usage_line_cost_state_check', sql`${table.costState} in ('estimated', 'zero', 'unknown')`),
    check('remote_usage_line_cost_usd_check', sql`${table.costUsd} is null or ${table.costUsd} > 0`),
    check('remote_usage_line_check', sql`(${table.costState} = 'estimated') = (${table.costUsd} is not null)`),
  ],
);

export const RUNTIME_PRIVILEGES: RuntimePrivilegeLimits = [
  [usageOperations, ['select', 'insert']],
  [usageReports, ['select', 'insert']],
  [usageLines, ['select', 'insert']],
];
