import type { UsageQuery } from '@pi-kit/remote-protocol';
import type { UsageCsvRow } from './usage.repository';

export class UsageCsv {
  constructor(private readonly data: { rows: readonly UsageCsvRow[]; truncated: boolean }) {}

  static readonly header = [
    'dispatched_at_utc',
    'source',
    'actor',
    'service_actor',
    'project',
    'runner_job_id',
    'runner_attempt',
    'coverage',
    'provider',
    'model',
    'requests',
    'input_tokens',
    'output_tokens',
    'cache_read_tokens',
    'cache_write_tokens',
    'cost_state',
    'estimated_cost_usd',
  ] as const;

  static field(value: string | number | null | undefined): string {
    if (value === null || value === undefined) return '""';
    let text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : value;
    if (typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  static line(values: readonly (string | number | null | undefined)[]): string {
    return values.map((value) => this.field(value)).join(',') + '\r\n';
  }

  download({ from, to }: Pick<UsageQuery, 'from' | 'to'>): { filename: string; contents: string } {
    return { filename: `team-usage-${from}-to-${to}.csv`, contents: this.render() };
  }

  render(): string {
    let out = UsageCsv.line(UsageCsv.header);
    for (const row of this.data.rows) {
      out += UsageCsv.line([
        row.dispatchedAt.toISOString(),
        row.source,
        row.actor,
        row.executor,
        row.project,
        row.jobId,
        row.attempt,
        row.coverage,
        row.provider,
        row.model,
        row.requests,
        row.input,
        row.output,
        row.cacheRead,
        row.cacheWrite,
        row.costState,
        row.costUsd,
      ]);
    }
    if (this.data.truncated) {
      const notice = UsageCsv.header.map((_, index) =>
        index === 0 ? 'Report shortened. Narrow the date range to export the remaining rows.' : '',
      );
      out += UsageCsv.line(notice);
    }
    return out;
  }
}
