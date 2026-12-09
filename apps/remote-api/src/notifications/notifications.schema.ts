import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { cloudAccounts } from '../identity/cloud-accounts.schema';
import { teamHosts } from '../teams/teams.schema';

export const notificationDevices = pgTable(
  'remote_notification_device',
  {
    id: text('id').primaryKey(),
    subject: text('subject').notNull(),
    email: text('email').notNull(),
    sessionDigest: text('session_digest').notNull(),
    platform: text('platform', { enum: ['ios', 'android'] }).notNull(),
    sealedToken: text('sealed_token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: 'remote_notification_device_subject_fkey',
      columns: [table.subject],
      foreignColumns: [cloudAccounts.subject],
    }).onDelete('cascade'),
    unique('remote_notification_device_session_digest_key').on(table.sessionDigest),
    check('remote_notification_device_platform_check', sql`${table.platform} in ('ios', 'android')`),
    index('remote_notification_device_subject').on(table.subject),
    index('remote_notification_device_expiry').on(table.expiresAt),
  ],
);

export const notificationDeliveries = pgTable(
  'remote_notification_delivery',
  {
    deviceId: text('device_id').notNull(),
    hostId: uuid('host_id').notNull(),
    threadId: text('thread_id').notNull(),
    attentionId: text('attention_id').notNull(),
    attempts: integer('attempts').notNull(),
    finished: boolean('finished').notNull(),
    retryAt: timestamp('retry_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'remote_notification_delivery_pkey',
      columns: [table.deviceId, table.hostId, table.threadId],
    }),
    foreignKey({
      name: 'remote_notification_delivery_device_id_fkey',
      columns: [table.deviceId],
      foreignColumns: [notificationDevices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'remote_notification_delivery_host_id_fkey',
      columns: [table.hostId],
      foreignColumns: [teamHosts.id],
    }).onDelete('cascade'),
  ],
);
