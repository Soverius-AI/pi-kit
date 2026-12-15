import { Inject, Injectable } from '@nestjs/common';
import type { UsageCostState } from '@pi-kit/remote-protocol';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudReader, type CloudTransaction } from '../database/cloud-database';
import { usageLines, usageOperations, usageReports } from './usage.schema';

export type RunnerOperation = {
  id: string;
  teamId: string;
  jobId: string;
  attempt: number;
  actor: string;
  executor: string;
  project: string;
};
export type InteractiveOperation = {
  id: string;
  teamId: string;
  hostId: string;
  threadId: string;
  operationId: string;
  actor: string;
  executor: string;
  project: string;
};
export type InteractiveAddress = Pick<InteractiveOperation, 'hostId' | 'threadId' | 'operationId'>;
export type ReportStatus = (typeof usageReports.$inferSelect)['status'];
export type UsageLine = {
  provider: string;
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costState: UsageCostState;
  costUsd: string | null;
};

@Injectable()
export class UsageLedgerRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  /** Cloud records the dispatch before the host starts a run. Skip these even after re-enrollment. */
  async insertLocal(
    tx: CloudTransaction,
    rows: (Pick<InteractiveOperation, 'id' | 'teamId' | 'hostId' | 'operationId' | 'executor'> & {
      dispatchedAt: Date;
    })[],
  ) {
    const recorded = await tx
      .select({ id: usageOperations.operationId })
      .from(usageOperations)
      .where(
        and(
          eq(usageOperations.teamId, rows[0].teamId),
          inArray(
            usageOperations.operationId,
            rows.map((row) => row.operationId),
          ),
        ),
      );
    const seen = new Set(recorded.map((row) => row.id));
    const pending = rows.filter((row) => !seen.has(row.operationId));
    if (!pending.length) return [];
    return tx
      .insert(usageOperations)
      .values(
        pending.map((row) => ({
          ...row,
          source: 'local' as const,
          actor: '',
          project: '',
        })),
      )
      .onConflictDoNothing()
      .returning({ id: usageOperations.id, operationId: usageOperations.operationId });
  }

  async insertRunnerOperation(tx: CloudTransaction, operation: RunnerOperation): Promise<void> {
    await tx
      .insert(usageOperations)
      .values({ ...operation, source: 'runner', dispatchedAt: sql`now()` })
      .onConflictDoNothing({ target: [usageOperations.jobId, usageOperations.attempt] });
  }

  async runnerOperation(tx: CloudTransaction, jobId: string, attempt: number): Promise<string | undefined> {
    const [operation] = await tx
      .select({ id: usageOperations.id })
      .from(usageOperations)
      .where(
        and(
          eq(usageOperations.jobId, jobId),
          eq(usageOperations.attempt, attempt),
          eq(usageOperations.source, 'runner'),
        ),
      );
    return operation?.id;
  }

  async insertInteractiveOperation(operation: InteractiveOperation): Promise<void> {
    await this.database.query((db) =>
      db
        .insert(usageOperations)
        .values({ ...operation, source: 'interactive', dispatchedAt: sql`now()` })
        .onConflictDoNothing({
          target: [usageOperations.hostId, usageOperations.threadId, usageOperations.operationId],
        }),
    );
  }

  async interactiveOwner(address: InteractiveAddress): Promise<{ teamId: string; actor: string } | undefined> {
    const [owner] = await this.database.query((db) =>
      db
        .select({ teamId: usageOperations.teamId, actor: usageOperations.actor })
        .from(usageOperations)
        .where(this.interactive(address)),
    );
    return owner;
  }

  async recentInteractiveOperation(
    tx: CloudTransaction,
    address: InteractiveAddress,
    windowMs: number,
  ): Promise<string | undefined> {
    const [operation] = await tx
      .select({ id: usageOperations.id })
      .from(usageOperations)
      .where(
        and(
          this.interactive(address),
          eq(usageOperations.source, 'interactive'),
          gt(usageOperations.dispatchedAt, sql`now() - ${windowMs} * interval '1 millisecond'`),
        ),
      );
    return operation?.id;
  }

  async insertReport(tx: CloudTransaction, operation: string, status: ReportStatus): Promise<boolean> {
    const [report] = await tx
      .insert(usageReports)
      .values({ operation, status, reportedAt: sql`now()` })
      .onConflictDoNothing({ target: usageReports.operation })
      .returning({ operation: usageReports.operation });
    return !!report;
  }

  async insertLines(tx: CloudTransaction, operation: string, lines: UsageLine[]): Promise<void> {
    if (lines.length) await tx.insert(usageLines).values(lines.map((line) => ({ operation, ...line })));
  }

  attemptUsage(db: CloudReader, teamId: string, jobIds: string[]) {
    return db
      .select({
        jobId: usageOperations.jobId,
        attempt: usageOperations.attempt,
        reportStatus: usageReports.status,
        requests: sql<number>`coalesce(sum(${usageLines.requests}),0)::float8`,
        input: sql<number>`coalesce(sum(${usageLines.input}),0)::float8`,
        output: sql<number>`coalesce(sum(${usageLines.output}),0)::float8`,
        cacheRead: sql<number>`coalesce(sum(${usageLines.cacheRead}),0)::float8`,
        cacheWrite: sql<number>`coalesce(sum(${usageLines.cacheWrite}),0)::float8`,
        estimatedUsd: sql<number>`coalesce(sum(${usageLines.costUsd}),0)::float8`,
        estimatedLines: sql<number>`count(${usageLines.operation}) filter (where ${usageLines.costState}='estimated')::int`,
        zeroLines: sql<number>`count(${usageLines.operation}) filter (where ${usageLines.costState}='zero')::int`,
        unknownLines: sql<number>`count(${usageLines.operation}) filter (where ${usageLines.costState}='unknown')::int`,
      })
      .from(usageOperations)
      .leftJoin(usageReports, eq(usageReports.operation, usageOperations.id))
      .leftJoin(usageLines, eq(usageLines.operation, usageReports.operation))
      .where(and(eq(usageOperations.teamId, teamId), inArray(usageOperations.jobId, jobIds)))
      .groupBy(usageOperations.id, usageOperations.jobId, usageOperations.attempt, usageReports.status);
  }

  private interactive({ hostId, threadId, operationId }: InteractiveAddress) {
    return and(
      eq(usageOperations.hostId, hostId),
      eq(usageOperations.threadId, threadId),
      eq(usageOperations.operationId, operationId),
    );
  }
}
