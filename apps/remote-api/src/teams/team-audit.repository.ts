import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudReader, type CloudTransaction } from '../database/cloud-database';
import type { Handover } from './owner-succession';
import { teamAudit } from './teams.schema';

export type TeamAuditEntry = { teamId: string; actor: string; action: string; target: string };

@Injectable()
export class TeamAuditRepository {
  static readonly PAGE = 50;

  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  static async write(db: CloudReader, entry: TeamAuditEntry): Promise<void> {
    await db.insert(teamAudit).values(entry);
  }

  static async lastHandover(tx: CloudTransaction, teamId: string): Promise<Handover | undefined> {
    const [handover] = await tx
      .select({
        action: sql<Handover['action']>`${teamAudit.action}`,
        actor: teamAudit.actor,
        target: teamAudit.target,
      })
      .from(teamAudit)
      .where(and(eq(teamAudit.teamId, teamId), sql`${teamAudit.action} in ('owner.transferred', 'owner.recovered')`))
      .orderBy(desc(teamAudit.id))
      .limit(1);
    return handover;
  }

  async recent(teamId: string, before?: string) {
    return this.database.query((db) =>
      db
        .select({
          id: sql<string>`${teamAudit.id}::text`,
          actor: teamAudit.actor,
          action: teamAudit.action,
          target: teamAudit.target,
          recordedAt: teamAudit.recordedAt,
        })
        .from(teamAudit)
        .where(and(eq(teamAudit.teamId, teamId), before ? sql`${teamAudit.id} < ${before}::bigint` : undefined))
        .orderBy(desc(teamAudit.id))
        .limit(TeamAuditRepository.PAGE + 1),
    );
  }

  recentCount(tx: CloudTransaction, teamId: string, actions: string[], seconds: number): Promise<number> {
    return tx.$count(
      teamAudit,
      and(
        eq(teamAudit.teamId, teamId),
        gt(teamAudit.recordedAt, sql`now() - ${seconds} * interval '1 second'`),
        inArray(teamAudit.action, actions),
      ),
    );
  }
}
