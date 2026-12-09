import { Inject, Injectable } from '@nestjs/common';
import type { RemoteNotificationDevice } from '@pi-kit/remote-protocol';
import { and, desc, eq, gt, inArray, lte, ne, not, or, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { notificationDeliveries, notificationDevices } from './notifications.schema';

type Platform = RemoteNotificationDevice['platform'];
export type Wait = { host: string; thread: string; attention: string };
export type Recipient = { host: string; team: string; subject: string; email: string };
export type NotificationDelivery = Wait & {
  device: string;
  session: string;
  team: string;
  subject: string;
  platform: Platform;
  sealed: string;
  attempts: number;
};
type Enrollment = {
  id: string;
  subject: string;
  email: string;
  sessionDigest: string;
  platform: Platform;
  sealedToken: string;
  days: number;
};

@Injectable()
export class NotificationRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async removeOthers(tx: CloudTransaction, session: string, keep: string): Promise<void> {
    await tx
      .delete(notificationDevices)
      .where(and(eq(notificationDevices.sessionDigest, session), ne(notificationDevices.id, keep)));
  }

  async enroll(tx: CloudTransaction, { days, ...device }: Enrollment): Promise<void> {
    await tx
      .insert(notificationDevices)
      .values({ ...device, expiresAt: sql`now() + ${days} * interval '1 day'` })
      .onConflictDoUpdate({
        target: notificationDevices.id,
        set: {
          subject: sql`excluded.subject`,
          email: sql`excluded.email`,
          sessionDigest: sql`excluded.session_digest`,
          sealedToken: sql`excluded.sealed_token`,
          expiresAt: sql`excluded.expires_at`,
        },
      });
  }

  async keepLatest(tx: CloudTransaction, subject: string, limit: number): Promise<void> {
    await tx
      .delete(notificationDevices)
      .where(
        inArray(
          notificationDevices.id,
          tx
            .select({ id: notificationDevices.id })
            .from(notificationDevices)
            .where(eq(notificationDevices.subject, subject))
            .orderBy(desc(notificationDevices.expiresAt), notificationDevices.id)
            .offset(limit),
        ),
      );
  }

  async removeSession(tx: CloudTransaction, session: string): Promise<void> {
    await tx.delete(notificationDevices).where(eq(notificationDevices.sessionDigest, session));
  }

  async removeExpired(): Promise<void> {
    await this.database.query((db) =>
      db.delete(notificationDevices).where(lte(notificationDevices.expiresAt, sql`now()`)),
    );
  }

  async removeDevice(device: string, session: string): Promise<void> {
    await this.database.query((db) =>
      db
        .delete(notificationDevices)
        .where(and(eq(notificationDevices.id, device), eq(notificationDevices.sessionDigest, session))),
    );
  }

  due(waits: Wait[], recipients: Recipient[], platforms: string[], limit: number): Promise<NotificationDelivery[]> {
    const enabled = notificationDevices.platform.enumValues.filter((platform) => platforms.includes(platform));
    return this.database.query((db) =>
      db
        .select({
          host: sql<string>`w.host`,
          thread: sql<string>`w.thread`,
          attention: sql<string>`w.attention`,
          team: sql<string>`r.team`,
          device: notificationDevices.id,
          session: notificationDevices.sessionDigest,
          subject: notificationDevices.subject,
          platform: notificationDevices.platform,
          sealed: notificationDevices.sealedToken,
          attempts: sql<number>`case when ${notificationDeliveries.attentionId} = w.attention
            then ${notificationDeliveries.attempts} else 0 end`,
        })
        .from(sql`jsonb_to_recordset(${JSON.stringify(waits)}::jsonb) w(host uuid, thread text, attention text)`)
        .innerJoin(
          sql`jsonb_to_recordset(${JSON.stringify(recipients)}::jsonb) r(host uuid, team uuid, subject text, email text)`,
          sql`r.host = w.host`,
        )
        .innerJoin(
          notificationDevices,
          sql`${notificationDevices.subject} = r.subject and ${notificationDevices.email} = r.email`,
        )
        .leftJoin(
          notificationDeliveries,
          and(
            eq(notificationDeliveries.deviceId, notificationDevices.id),
            sql`${notificationDeliveries.hostId} = w.host`,
            sql`${notificationDeliveries.threadId} = w.thread`,
          ),
        )
        .where(
          and(
            gt(notificationDevices.expiresAt, sql`now()`),
            inArray(notificationDevices.platform, enabled),
            or(
              sql`${notificationDeliveries.attentionId} is distinct from w.attention`,
              and(not(notificationDeliveries.finished), lte(notificationDeliveries.retryAt, sql`now()`)),
            ),
          ),
        )
        .limit(limit),
    );
  }

  async recordDelivery(
    { device, session, host, thread, attention }: NotificationDelivery,
    attempts: number,
    finished: boolean,
    retrySeconds: number,
  ): Promise<void> {
    await this.database.query((db) =>
      db
        .insert(notificationDeliveries)
        .select(
          db
            .select({
              deviceId: notificationDevices.id,
              hostId: sql<string>`${host}::uuid`.as('host_id'),
              threadId: sql<string>`${thread}`.as('thread_id'),
              attentionId: sql<string>`${attention}`.as('attention_id'),
              attempts: sql<number>`${attempts}`.as('attempts'),
              finished: sql<boolean>`${finished}`.as('finished'),
              retryAt: sql<Date>`now() + ${retrySeconds} * interval '1 second'`.as('retry_at'),
            })
            .from(notificationDevices)
            .where(and(eq(notificationDevices.id, device), eq(notificationDevices.sessionDigest, session))),
        )
        .onConflictDoUpdate({
          target: [notificationDeliveries.deviceId, notificationDeliveries.hostId, notificationDeliveries.threadId],
          set: {
            attentionId: sql`excluded.attention_id`,
            attempts: sql`excluded.attempts`,
            finished: sql`excluded.finished`,
            retryAt: sql`excluded.retry_at`,
          },
        }),
    );
  }
}
