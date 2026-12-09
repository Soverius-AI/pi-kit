import {
  type UsageDateRange,
  type UsageCostState,
  type UsageCounts,
  type UsageCoverage,
  type UsageDay,
  type UsagePeriod,
  type UsageTotals,
} from '@pi-kit/remote-protocol';

export type CoverageCount = { coverage: keyof Omit<UsageCoverage, 'operations'>; count: number };
export type CostLineSum = UsageCounts & { costState: UsageCostState; lines: number; usd: number };
export type DayCoverageRow = CoverageCount & { day: string };
export type DayLineRow = CostLineSum & { day: string };

export class UsageRollup {
  readonly coverage: UsageCoverage = { operations: 0, measured: 0, pending: 0, missing: 0 };
  readonly totals: UsageTotals = {
    requests: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: { estimatedUsd: 0, estimatedLines: 0, zeroLines: 0, unknownLines: 0 },
  };

  recordCoverage({ coverage, count }: CoverageCount): void {
    this.coverage[coverage] += count;
    this.coverage.operations += count;
  }

  recordLine(row: CostLineSum): void {
    this.totals.requests += row.requests;
    this.totals.input += row.input;
    this.totals.output += row.output;
    this.totals.cacheRead += row.cacheRead;
    this.totals.cacheWrite += row.cacheWrite;
    const cost = this.totals.cost;
    if (row.costState === 'estimated') {
      cost.estimatedUsd += row.usd;
      cost.estimatedLines += row.lines;
    } else if (row.costState === 'zero') cost.zeroLines += row.lines;
    else cost.unknownLines += row.lines;
  }

  static byDay(
    range: UsageDateRange,
    coverageRows: readonly DayCoverageRow[],
    lineRows: readonly DayLineRow[],
  ): { daily: UsageDay[]; previous?: UsagePeriod; coverage: UsageCoverage; totals: UsageTotals } {
    const previousRange = range.previous();
    const previous = new UsageRollup();
    const total = new UsageRollup();
    const daily = new Map(range.days().map((day) => [day, new UsageRollup()]));

    for (const row of coverageRows) {
      const day = daily.get(row.day);
      if (day) {
        day.recordCoverage(row);
        total.recordCoverage(row);
      } else if (previousRange?.includes(row.day)) previous.recordCoverage(row);
    }
    for (const row of lineRows) {
      const day = daily.get(row.day);
      if (day) {
        day.recordLine(row);
        total.recordLine(row);
      } else if (previousRange?.includes(row.day)) previous.recordLine(row);
    }
    return {
      daily: [...daily].map(([day, { coverage, totals }]) => ({ day, coverage, ...totals })),
      previous: previousRange
        ? { from: previousRange.from, to: previousRange.to, coverage: previous.coverage, totals: previous.totals }
        : undefined,
      coverage: total.coverage,
      totals: total.totals,
    };
  }
}
