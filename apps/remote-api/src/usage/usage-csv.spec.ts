import { expect, it } from 'vitest';
import { UsageCsv } from './usage-csv';

it('quotes every field and doubles embedded quotes, keeping commas and newlines inside one cell', () => {
  expect(UsageCsv.field('a "b", c\nd')).toBe('"a ""b"", c\nd"');
  expect(UsageCsv.field(null)).toBe('""');
  expect(UsageCsv.field(12)).toBe('"12"');
});

it('neutralizes spreadsheet formulas, including after leading whitespace', () => {
  for (const value of ['=HYPERLINK("x")', '+1', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd', '  =1'])
    expect(UsageCsv.field(value).startsWith(`"'`)).toBe(true);
  expect(UsageCsv.field('runner:lab')).toBe('"runner:lab"');
});

it('exports one row per measured model line and blank counts for unmeasured operations', () => {
  const at = new Date('2026-11-02T10:00:00Z');
  const csv = new UsageCsv({
    rows: [
      {
        dispatchedAt: at,
        source: 'runner',
        actor: '=evil()',
        executor: 'runner:lab',
        project: 'https://git.example/test/tasks',
        jobId: '0f5b2f9e-4c55-4b8e-9c9e-0d7f6b8c1a11',
        attempt: 1,
        coverage: 'measured',
        provider: 'llama-swap',
        model: 'runner-fixture',
        requests: '2',
        input: '100',
        output: '20',
        cacheRead: '0',
        cacheWrite: '0',
        costState: 'unknown',
        costUsd: null,
      },
      {
        dispatchedAt: at,
        source: 'interactive',
        actor: 'member',
        executor: 'host:Lab',
        project: 'Lab',
        jobId: null,
        attempt: null,
        coverage: 'missing',
        provider: null,
        model: null,
        requests: null,
        input: null,
        output: null,
        cacheRead: null,
        cacheWrite: null,
        costState: null,
        costUsd: null,
      },
    ],
    truncated: false,
  }).render();
  const lines = csv.split('\r\n');
  expect(lines[0]).toBe(UsageCsv.header.map((h) => `"${h}"`).join(','));
  expect(lines[1]).toContain(`"'=evil()"`);
  expect(lines[1]).toContain('"unknown",""');
  expect(lines[2]).toContain('"missing","","","","","","","","",""');
  expect(lines).toHaveLength(4);
});

it('keeps the truncation notice inside the CSV column structure', () => {
  const csv = new UsageCsv({ rows: [], truncated: true }).render();
  const [, notice] = csv.split('\r\n');
  expect(notice).toContain('Report shortened.');
  expect(notice.split(',')).toHaveLength(UsageCsv.header.length);
});
