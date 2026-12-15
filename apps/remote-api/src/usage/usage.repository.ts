import { Injectable } from '@nestjs/common';
import {
  INTERACTIVE_USAGE_WINDOW_MS,
  USAGE_CSV_MAX_ROWS,
  type UsageCostState,
  type UsageQuery,
  type UsageSource,
} from '@pi-kit/remote-protocol';
import { and, eq, sql } from 'drizzle-orm';
import type { CloudReader } from '../database/cloud-database';
import type { CoverageCount } from './usage-series';
import { usageLines, usageOperations, usageReports } from './usage.schema';

type Coverage = CoverageCount['coverage'];
export type RunningAttempts = readonly { jobId: string; attempt: number }[];

export type UsageCsvRow = {
  dispatchedAt: Date;
  source: UsageSource;
  actor: string;
  executor: string;
  project: string;
  jobId: string | null;
  attempt: number | null;
  coverage: CoverageCount['coverage'];
  provider: string | null;
  model: string | null;
  requests: string | null;
  input: string | null;
  output: string | null;
  cacheRead: string | null;
  cacheWrite: string | null;
  costState: UsageCostState | null;
  costUsd: string | null;
};

@Injectable()
export class UsageRepository {
  static readonly LINE_GROUP_LIMIT = 20_000;
  static readonly OPTION_LIMIT = 500;

  coverageRows(db: CloudReader, team: string, query: UsageQuery, actor: string | undefined, running: RunningAttempts) {
    return db
      .select({
        source: usageOperations.source,
        actor: usageOperations.actor,
        executor: usageOperations.executor,
        coverage: this.coverage(running),
        count: sql<number>`count(*)::int`,
      })
      .from(usageOperations)
      .leftJoin(usageReports, eq(usageReports.operation, usageOperations.id))
      .where(this.operations(team, query, actor))
      .groupBy(sql`1,2,3,4`);
  }

  lineRows(db: CloudReader, team: string, query: UsageQuery, actor: string | undefined) {
    return db
      .select({
        source: usageOperations.source,
        actor: usageOperations.actor,
        executor: usageOperations.executor,
        project: usageOperations.project,
        provider: usageLines.provider,
        model: usageLines.model,
        costState: usageLines.costState,
        ...this.lineSums(),
      })
      .from(usageOperations)
      .innerJoin(usageLines, eq(usageLines.operation, usageOperations.id))
      .where(and(this.operations(team, query, actor), this.lines(query)))
      .groupBy(sql`1,2,3,4,5,6,7`)
      .orderBy(sql`1,2,3,4,5,6,7`)
      .limit(UsageRepository.LINE_GROUP_LIMIT + 1);
  }

  projects(db: CloudReader, team: string, query: UsageQuery, actor: string | undefined) {
    return db
      .selectDistinct({ project: usageOperations.project })
      .from(usageOperations)
      .where(and(this.unfiltered(team, query, actor), sql`${usageOperations.source} <> 'local'`))
      .orderBy(usageOperations.project)
      .limit(UsageRepository.OPTION_LIMIT);
  }

  models(db: CloudReader, team: string, query: UsageQuery, actor: string | undefined) {
    return db
      .selectDistinct({ provider: usageLines.provider, model: usageLines.model })
      .from(usageOperations)
      .innerJoin(usageLines, eq(usageLines.operation, usageOperations.id))
      .where(this.unfiltered(team, query, actor))
      .orderBy(usageLines.provider, usageLines.model)
      .limit(UsageRepository.OPTION_LIMIT);
  }

  dailyRows(db: CloudReader, team: string, query: UsageQuery, actor: string | undefined, running: RunningAttempts) {
    const where = this.operations(team, query, actor);
    const day = sql<string>`to_char((${usageOperations.dispatchedAt} at time zone 'UTC')::date, 'YYYY-MM-DD')`;
    return Promise.all([
      db
        .select({ day, coverage: this.coverage(running), count: sql<number>`count(*)::int` })
        .from(usageOperations)
        .leftJoin(usageReports, eq(usageReports.operation, usageOperations.id))
        .where(where)
        .groupBy(sql`1,2`),
      db
        .select({ day, costState: usageLines.costState, ...this.lineSums() })
        .from(usageOperations)
        .innerJoin(usageLines, eq(usageLines.operation, usageOperations.id))
        .where(and(where, this.lines(query)))
        .groupBy(sql`1,2`),
    ]);
  }

  async csvRows(
    db: CloudReader,
    team: string,
    query: UsageQuery,
    running: RunningAttempts,
  ): Promise<{ rows: UsageCsvRow[]; truncated: boolean }> {
    const filtered = !!(query.provider || query.model);
    const rows = await db
      .select({
        dispatchedAt: usageOperations.dispatchedAt,
        source: usageOperations.source,
        actor: usageOperations.actor,
        executor: usageOperations.executor,
        project: usageOperations.project,
        jobId: usageOperations.jobId,
        attempt: usageOperations.attempt,
        coverage: this.coverage(running),
        provider: usageLines.provider,
        model: usageLines.model,
        requests: sql<string | null>`${usageLines.requests}::text`,
        input: sql<string | null>`${usageLines.input}::text`,
        output: sql<string | null>`${usageLines.output}::text`,
        cacheRead: sql<string | null>`${usageLines.cacheRead}::text`,
        cacheWrite: sql<string | null>`${usageLines.cacheWrite}::text`,
        costState: usageLines.costState,
        costUsd: sql<string | null>`${usageLines.costUsd}::text`,
      })
      .from(usageOperations)
      .leftJoin(usageReports, eq(usageReports.operation, usageOperations.id))
      .leftJoin(usageLines, and(eq(usageLines.operation, usageReports.operation), this.lines(query)))
      .where(
        and(
          this.operations(team, query),
          filtered
            ? sql`(${usageLines.operation} is not null or ${usageReports.status} is distinct from 'measured')`
            : undefined,
        ),
      )
      .orderBy(usageOperations.dispatchedAt, usageOperations.id, usageLines.provider, usageLines.model)
      .limit(USAGE_CSV_MAX_ROWS + 1);
    return { rows: rows.slice(0, USAGE_CSV_MAX_ROWS), truncated: rows.length > USAGE_CSV_MAX_ROWS };
  }

  private operations(team: string, query: UsageQuery, actor?: string) {
    return and(
      eq(usageOperations.teamId, team),
      sql`${usageOperations.dispatchedAt} >= (${query.from}::date)::timestamp at time zone 'UTC'`,
      sql`${usageOperations.dispatchedAt} < ((${query.to}::date) + 1)::timestamp at time zone 'UTC'`,
      actor === undefined
        ? undefined
        : and(eq(usageOperations.actor, actor), sql`${usageOperations.source} <> 'local'`),
      query.project ? eq(usageOperations.project, query.project) : undefined,
      query.source ? eq(usageOperations.source, query.source) : undefined,
      sql`not exists (select 1 from ${usageReports} released
        where released.operation = ${usageOperations.id} and released.status = 'released')`,
    );
  }

  private unfiltered(team: string, query: UsageQuery, actor?: string) {
    return this.operations(team, { ...query, project: undefined, source: undefined }, actor);
  }

  private lines(query: UsageQuery) {
    return and(
      query.provider ? eq(usageLines.provider, query.provider) : undefined,
      query.model ? eq(usageLines.model, query.model) : undefined,
    );
  }

  private coverage(running: RunningAttempts) {
    const attemptRunning = running.length
      ? sql`(${usageOperations.jobId}, ${usageOperations.attempt}) in (
          select listed."jobId", listed."attempt"
          from jsonb_to_recordset(${JSON.stringify(running)}::jsonb) as listed("jobId" uuid, "attempt" int))`
      : sql`false`;
    return sql<Coverage>`case
      when ${usageReports.status}='measured' then 'measured'
      when ${usageReports.status}='unavailable' then 'missing'
      when ${usageOperations.source}='runner' and ${attemptRunning} then 'pending'
      when ${usageOperations.source}='interactive'
        and ${usageOperations.dispatchedAt} > now() - ${INTERACTIVE_USAGE_WINDOW_MS} * interval '1 millisecond'
        then 'pending'
      else 'missing' end`;
  }

  private lineSums() {
    return {
      lines: sql<number>`count(*)::int`,
      requests: sql<number>`sum(${usageLines.requests})::float8`,
      input: sql<number>`sum(${usageLines.input})::float8`,
      output: sql<number>`sum(${usageLines.output})::float8`,
      cacheRead: sql<number>`sum(${usageLines.cacheRead})::float8`,
      cacheWrite: sql<number>`sum(${usageLines.cacheWrite})::float8`,
      usd: sql<number>`coalesce(sum(${usageLines.costUsd}),0)::float8`,
    };
  }
}
