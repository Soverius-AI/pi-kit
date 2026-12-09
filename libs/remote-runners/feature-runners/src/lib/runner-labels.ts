export class RunnerLabels {
  static readonly machine = {
    waiting: 'cloud.runners.machine.status.waiting',
    online: 'cloud.runners.machine.status.online',
    busy: 'cloud.runners.machine.status.busy',
    offline: 'cloud.runners.machine.status.offline',
    draining: 'cloud.runners.machine.status.draining',
    revoked: 'cloud.runners.machine.status.revoked',
  } as const;
  static readonly job = {
    queued: 'cloud.runners.job.state.queued',
    running: 'cloud.runners.job.state.running',
    succeeded: 'cloud.runners.job.state.succeeded',
    failed: 'cloud.runners.job.state.failed',
    cancelled: 'cloud.runners.job.state.cancelled',
  } as const;
  static readonly validation = {
    passed: 'cloud.runners.outcomes.validation.passed',
    failed: 'cloud.runners.outcomes.validation.failed',
    not_run: 'cloud.runners.outcomes.validation.notRun',
  } as const;
  static readonly check = {
    passed: 'cloud.runners.report.checkResult.passed',
    failed: 'cloud.runners.report.checkResult.failed',
    skipped: 'cloud.runners.report.checkResult.skipped',
  } as const;
  private static readonly attempts: ReadonlyMap<string, string> = new Map([
    ['running', 'cloud.runners.attempt.state.running'],
    ['lost', 'cloud.runners.attempt.state.lost'],
    ['released', 'cloud.runners.attempt.state.released'],
    ['succeeded', 'cloud.runners.attempt.state.succeeded'],
    ['failed', 'cloud.runners.attempt.state.failed'],
    ['cancelled', 'cloud.runners.attempt.state.cancelled'],
  ]);

  static attempt(state: string): string {
    return RunnerLabels.attempts.get(state) ?? 'cloud.runners.attempt.state.unknown';
  }
}
