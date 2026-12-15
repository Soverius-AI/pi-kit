import { Inject, Injectable } from '@nestjs/common';
import { UsageDateRange, type UsageQuery, type UsageReport } from '@pi-kit/remote-protocol';
import { CloudDatabase } from '../database/cloud-database';
import { RunnersService } from '../runners/runners.service';
import { UsageReportAssembly } from './usage-report';
import { UsageRollup } from './usage-series';
import { UsageRepository, type UsageCsvRow } from './usage.repository';

@Injectable()
export class UsageReader {
  static readonly JOB_LIMIT = 5_000;

  private static readonly SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

  constructor(
    @Inject(UsageRepository) private readonly usage: UsageRepository,
    @Inject(RunnersService) private readonly runners: RunnersService,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  async report(team: string, subject: string, query: UsageQuery): Promise<UsageReport> {
    return this.database.transaction(async (tx) => {
      const actor = query.scope === 'mine' ? subject : undefined;
      const range = new UsageDateRange(query.from, query.to);
      const running = await this.runners.runningAttempts(tx, team);
      const [coverageRows, lineRows, projects, models, runners, [dayCoverage, dayLines]] = await Promise.all([
        this.usage.coverageRows(tx, team, query, actor, running),
        this.usage.lineRows(tx, team, query, actor),
        this.usage.projects(tx, team, query, actor),
        this.usage.models(tx, team, query, actor),
        query.source && query.source !== 'runner'
          ? Promise.resolve(null)
          : this.runners.reliability(tx, team, {
              from: query.from,
              to: query.to,
              actor,
              project: query.project,
              limit: UsageReader.JOB_LIMIT,
            }),
        this.usage.dailyRows(tx, team, { ...query, from: range.previous()?.from ?? query.from }, actor, running),
      ]);
      return UsageReportAssembly.build({
        query,
        subject,
        coverageRows,
        lineRows,
        lineLimit: UsageRepository.LINE_GROUP_LIMIT,
        projects,
        models,
        runners,
        series: UsageRollup.byDay(range, dayCoverage, dayLines),
      });
    }, UsageReader.SNAPSHOT);
  }

  async summary(team: string, subject: string, query: UsageQuery): Promise<Pick<UsageReport, 'coverage' | 'totals'>> {
    return this.database.transaction(async (tx) => {
      const actor = query.scope === 'mine' ? subject : undefined;
      const running = await this.runners.runningAttempts(tx, team);
      const [coverage, lines] = await this.usage.dailyRows(tx, team, query, actor, running);
      const summary = new UsageRollup();
      for (const row of coverage) summary.recordCoverage(row);
      for (const row of lines) summary.recordLine(row);
      return { coverage: summary.coverage, totals: summary.totals };
    }, UsageReader.SNAPSHOT);
  }

  async csv(team: string, query: UsageQuery): Promise<{ rows: UsageCsvRow[]; truncated: boolean }> {
    return this.database.transaction(
      async (tx) => this.usage.csvRows(tx, team, query, await this.runners.runningAttempts(tx, team)),
      UsageReader.SNAPSHOT,
    );
  }
}
