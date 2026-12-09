import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { sessionArchive } from './session-archive.schema';

type ArchivedSession = Pick<
  typeof sessionArchive.$inferInsert,
  'teamId' | 'hostId' | 'hostName' | 'threadId' | 'title' | 'updatedMs' | 'sealed'
>;

@Injectable()
export class SessionArchiveRepository {
  static readonly LIST_LIMIT = 100;
  static readonly REWRAP_BATCH = 32;

  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async save(tx: CloudTransaction, session: ArchivedSession): Promise<boolean> {
    const [saved] = await tx
      .insert(sessionArchive)
      .values(session)
      .onConflictDoUpdate({
        target: [sessionArchive.teamId, sessionArchive.hostId, sessionArchive.threadId],
        set: {
          hostName: sql`excluded.host_name`,
          title: sql`excluded.title`,
          updatedMs: sql`excluded.updated_ms`,
          sealed: sql`excluded.sealed`,
        },
        setWhere: sql`${sessionArchive.updatedMs} <= excluded.updated_ms`,
      })
      .returning({ thread: sessionArchive.threadId });
    return !!saved;
  }

  list(team: string) {
    return this.database.query((db) =>
      db
        .select({
          host: sessionArchive.hostId,
          hostName: sessionArchive.hostName,
          thread: sessionArchive.threadId,
          title: sessionArchive.title,
          updatedAt: sessionArchive.updatedMs,
        })
        .from(sessionArchive)
        .where(eq(sessionArchive.teamId, team))
        .orderBy(desc(sessionArchive.updatedMs), sessionArchive.hostId, sessionArchive.threadId)
        .limit(SessionArchiveRepository.LIST_LIMIT),
    );
  }

  async find(team: string, host: string, thread: string): Promise<string | undefined> {
    const [row] = await this.database.query((db) =>
      db
        .select({ sealed: sessionArchive.sealed })
        .from(sessionArchive)
        .where(
          and(eq(sessionArchive.teamId, team), eq(sessionArchive.hostId, host), eq(sessionArchive.threadId, thread)),
        ),
    );
    return row?.sealed;
  }

  async rewrap(
    tx: CloudTransaction,
    team: string,
    rewrap: (host: string, thread: string, sealed: string) => string,
  ): Promise<number> {
    let cursor: { host: string; thread: string } | undefined;
    let changed = 0;
    for (;;) {
      const batch = await tx
        .select({ host: sessionArchive.hostId, thread: sessionArchive.threadId, sealed: sessionArchive.sealed })
        .from(sessionArchive)
        .where(
          and(
            eq(sessionArchive.teamId, team),
            cursor
              ? sql`(${sessionArchive.hostId},${sessionArchive.threadId}) > (${cursor.host},${cursor.thread})`
              : undefined,
          ),
        )
        .orderBy(sessionArchive.hostId, sessionArchive.threadId)
        .limit(SessionArchiveRepository.REWRAP_BATCH)
        .for('update');
      if (!batch.length) return changed;
      for (const { host, thread, sealed } of batch) {
        const updated = rewrap(host, thread, sealed);
        if (updated === sealed) continue;
        await tx
          .update(sessionArchive)
          .set({ sealed: updated })
          .where(
            and(eq(sessionArchive.teamId, team), eq(sessionArchive.hostId, host), eq(sessionArchive.threadId, thread)),
          );
        changed++;
      }
      cursor = batch.at(-1);
    }
  }
}
