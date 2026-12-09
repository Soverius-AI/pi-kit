import { TestBed } from '@angular/core/testing';
import { DELETED_ACCOUNT_SUBJECT, type UsageReport } from '@pi-kit/remote-protocol';
import { UsageBreakdown } from './usage-breakdown';

describe('UsageBreakdown', () => {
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
    to: '2026-12-07',
    generatedAt: '2026-12-08T00:00:00.000Z',
    coverage,
    totals,
    bySource: [],
    byModel: [],
    byProject: [],
    byActor: [
      { actor: 'alice@example.com', coverage, ...totals },
      { actor: DELETED_ACCOUNT_SUBJECT, coverage, ...totals },
    ],
    byExecutor: [],
    options: { projects: [], providers: [], models: [] },
    truncated: false,
    runners: null,
  };

  it('names the usage of a deleted account as such, not by the id that stands in for it', async () => {
    const fixture = TestBed.createComponent(UsageBreakdown);
    fixture.componentRef.setInput('report', report);
    fixture.componentRef.setInput('dimension', 'people');
    await fixture.whenStable();

    const names = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.usage-name')].map((name) =>
      name.textContent?.trim(),
    );
    expect(names).toEqual(['alice@example.com', 'Deleted account']);
  });
});
