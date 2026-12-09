import type { RunnerResult } from '@pi-kit/remote-protocol';

export class FailedRunnerResult {
  static readonly reportLimit = 8000;
  static readonly oversized = 'The result exceeds the runner upload limit.';

  static of(report: string, logs: string[] = []): RunnerResult {
    return {
      status: 'failed',
      report: report.slice(0, FailedRunnerResult.reportLimit),
      diff: '',
      check: 'skipped',
      logs,
    };
  }
}
