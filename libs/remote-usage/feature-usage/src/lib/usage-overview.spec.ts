import { TestBed } from '@angular/core/testing';
import type { UsageReport } from '@pi-kit/remote-protocol';
import { UsageOverview } from './usage-overview';

describe('UsageOverview', () => {
  const coverage = { operations: 1, measured: 1, pending: 0, missing: 0 };
  const totals = {
    requests: 1,
    input: 10,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    cost: { estimatedUsd: 0.01, estimatedLines: 1, zeroLines: 0, unknownLines: 0 },
  };
  const report: UsageReport = {
    scope: 'team',
    subject: 'alice',
    from: '2026-12-01',
    to: '2026-12-02',
    generatedAt: '2026-12-03T00:00:00.000Z',
    coverage,
    totals,
    bySource: [],
    byModel: [],
    byProject: [],
    byActor: [],
    byExecutor: [],
    options: { projects: [], providers: [], models: [] },
    truncated: false,
    runners: null,
  };

  it('omits only the complete estimate note and preserves cost qualifications', async () => {
    const fixture = TestBed.createComponent(UsageOverview);
    const root: HTMLElement = fixture.nativeElement;
    const note = () => root.querySelector('.usage-kpi:first-child .usage-kpi-note');
    fixture.componentRef.setInput('report', report);
    await fixture.whenStable();
    expect(note()).toBeNull();
    for (const [estimatedLines, zeroLines, unknownLines] of [
      [1, 0, 1],
      [0, 1, 0],
      [0, 0, 1],
      [0, 0, 0],
    ]) {
      const cost = { estimatedLines, zeroLines, unknownLines, estimatedUsd: estimatedLines * 0.01 };
      fixture.componentRef.setInput('report', { ...report, totals: { ...totals, cost } });
      await fixture.whenStable();
      expect(note()?.textContent?.trim()).toBeTruthy();
      if (estimatedLines) expect(root.querySelector('.usage-kpi-value')?.textContent).toContain('≥');
    }
  });

  it('matches the legend to the metric and retains the daily values table', async () => {
    const fixture = TestBed.createComponent(UsageOverview);
    const root: HTMLElement = fixture.nativeElement;
    const legend = () => [...root.querySelectorAll<HTMLElement>('.usage-swatch')].map((item) => item.dataset['state']);
    const daily = [
      { day: report.from, ...totals, coverage: { ...coverage, operations: 2, missing: 1 } },
      {
        day: report.to,
        ...totals,
        coverage,
        cost: { ...totals.cost, estimatedUsd: 0, estimatedLines: 0, unknownLines: 1 },
      },
    ];
    fixture.componentRef.setInput('report', { ...report, daily });
    await fixture.whenStable();
    expect(legend()).toEqual(['complete', 'partial']);
    const metrics = root.querySelectorAll<HTMLButtonElement>('.usage-card-head [role=radio]');
    metrics[1].click();
    await fixture.whenStable();
    expect(legend()).toEqual(['partial', 'unknown']);
    metrics[3].click();
    await fixture.whenStable();
    expect(legend()).toEqual(['complete']);
    expect(root.querySelectorAll('.usage-details tbody tr')).toHaveLength(2);
  });
});
