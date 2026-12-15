import {
  UsageTokens,
  type RunnerReliability,
  type UsageModel,
  type UsageQuery,
  type UsageReport,
  type UsageSource,
  type UsageTotals,
} from '@pi-kit/remote-protocol';
import { UsageRollup, type CoverageCount } from './usage-series';

type LineCount = Parameters<UsageRollup['recordLine']>[0];
type CoverageRow = CoverageCount & { source: UsageSource; actor: string; executor: string };
type LineRow = LineCount & {
  source: UsageSource;
  actor: string;
  executor: string;
  project: string;
  provider: string;
  model: string;
};
type Series = Pick<UsageReport, 'coverage' | 'totals' | 'daily' | 'previous'>;

export class UsageReportAssembly {
  static build(input: {
    query: UsageQuery;
    subject: string;
    coverageRows: readonly CoverageRow[];
    lineRows: readonly LineRow[];
    lineLimit: number;
    projects: readonly { project: string }[];
    models: { provider: string; model: string }[];
    runners: RunnerReliability | null;
    series: Series;
  }): UsageReport {
    const { query, subject, coverageRows, lineRows, lineLimit, projects, models, runners, series } = input;
    const bySource = new Map<UsageSource, UsageRollup>();
    const byActor = new Map<string, UsageRollup>();
    const byExecutor = new Map<string, UsageRollup>();
    const byModel = new Map<string, UsageModel & { usage: UsageRollup }>();
    const byProject = new Map<string, UsageRollup>();
    for (const row of coverageRows) {
      UsageReportAssembly.group(bySource, row.source).recordCoverage(row);
      if (row.source !== 'local') UsageReportAssembly.group(byActor, row.actor).recordCoverage(row);
      UsageReportAssembly.group(byExecutor, row.executor).recordCoverage(row);
    }
    for (const row of lineRows.slice(0, lineLimit)) {
      UsageReportAssembly.group(bySource, row.source).recordLine(row);
      if (row.source !== 'local') UsageReportAssembly.group(byActor, row.actor).recordLine(row);
      UsageReportAssembly.group(byExecutor, row.executor).recordLine(row);
      if (row.source !== 'local') UsageReportAssembly.group(byProject, row.project).recordLine(row);
      const modelKey = `${row.provider}\0${row.model}`;
      let model = byModel.get(modelKey);
      if (!model) {
        model = { provider: row.provider, model: row.model, usage: new UsageRollup() };
        byModel.set(modelKey, model);
      }
      model.usage.recordLine(row);
    }
    return {
      scope: query.scope,
      subject,
      from: query.from,
      to: query.to,
      generatedAt: new Date().toISOString(),
      coverage: series.coverage,
      totals: series.totals,
      bySource: [...bySource].map(([source, usage]) => ({ source, coverage: usage.coverage, ...usage.totals })),
      byModel: [...byModel.values()]
        .map(({ provider, model, usage }) => ({ provider, model, ...usage.totals }))
        .sort(UsageReportAssembly.compareTotals),
      byProject: [...byProject]
        .map(([project, usage]) => ({ project, ...usage.totals }))
        .sort(UsageReportAssembly.compareTotals),
      byActor: [...byActor]
        .map(([actor, usage]) => ({ actor, coverage: usage.coverage, ...usage.totals }))
        .sort(UsageReportAssembly.compareTotals),
      byExecutor: [...byExecutor]
        .map(([executor, usage]) => ({ executor, coverage: usage.coverage, ...usage.totals }))
        .sort(UsageReportAssembly.compareTotals),
      options: {
        projects: projects.map(({ project }) => project),
        providers: [...new Set(models.map(({ provider }) => provider))],
        models,
      },
      truncated: lineRows.length > lineLimit,
      runners,
      daily: series.daily,
      previous: series.previous,
    };
  }

  private static group<Key>(groups: Map<Key, UsageRollup>, key: Key): UsageRollup {
    let usage = groups.get(key);
    if (!usage) {
      usage = new UsageRollup();
      groups.set(key, usage);
    }
    return usage;
  }

  private static compareTotals(a: UsageTotals, b: UsageTotals): number {
    return b.cost.estimatedUsd - a.cost.estimatedUsd || UsageTokens.total(b) - UsageTokens.total(a);
  }
}
