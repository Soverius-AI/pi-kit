import { UsageDateRange } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { UsageRollup, type DayLineRow } from './usage-series';

const line = (day: string, costState: DayLineRow['costState'], usd = 0): DayLineRow => ({
  day,
  costState,
  lines: 1,
  requests: 2,
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  usd,
});

describe('usage daily series', () => {
  it('enumerates inclusive UTC days across month and leap boundaries', () => {
    expect(new UsageDateRange('2028-02-28', '2028-03-01').days()).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
    expect(new UsageDateRange('0001-01-01', '0001-01-01').previous()).toBeUndefined();
    expect(new UsageDateRange('2026-12-04', '2026-12-04').days()).toEqual(['2026-12-04']);
    expect(new UsageDateRange('2025-01-01', '2025-12-31').days()).toHaveLength(365);
    expect(new UsageDateRange('2026-11-01', '2026-11-30').previous()).toEqual({ from: '2026-10-02', to: '2026-10-31' });
  });

  it('keeps quiet days as known zeros and separates missing coverage and unknown prices', () => {
    const { daily, previous, totals } = UsageRollup.byDay(
      new UsageDateRange('2026-11-01', '2026-11-03'),
      [
        { day: '2026-11-01', coverage: 'measured', count: 2 },
        { day: '2026-11-03', coverage: 'missing', count: 1 },
        { day: '2026-10-30', coverage: 'measured', count: 4 },
        { day: '2026-10-01', coverage: 'measured', count: 9 },
      ],
      [line('2026-11-01', 'estimated', 0.5), line('2026-11-01', 'unknown'), line('2026-10-31', 'estimated', 2)],
    );
    expect(daily.map((d) => d.day)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
    expect(daily[0]).toMatchObject({
      coverage: { operations: 2, measured: 2 },
      requests: 4,
      cost: { estimatedUsd: 0.5, estimatedLines: 1, unknownLines: 1 },
    });
    expect(daily[1]).toMatchObject({ coverage: { operations: 0 }, requests: 0, cost: { estimatedLines: 0 } });
    expect(daily[2]).toMatchObject({ coverage: { operations: 1, missing: 1 }, requests: 0 });
    expect(totals).toMatchObject({ requests: 4, cost: { estimatedUsd: 0.5, unknownLines: 1 } });
    expect(previous).toMatchObject({
      from: '2026-10-29',
      to: '2026-10-31',
      coverage: { operations: 4, measured: 4 },
      totals: { requests: 2, cost: { estimatedUsd: 2 } },
    });
  });
});
