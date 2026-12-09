import type {
  CloudErrorCode,
  RunnerAttemptCoverage,
  RunnerAttemptFacts,
  RunnerJobOutcomes,
  RunnerJobState,
  RunnerReliability,
  RunnerStopCategory,
  UsageTotals,
} from '@pi-kit/remote-protocol';

export type AttemptFactRow = {
  jobId: string;
  attempt: number;
  runner: string;
  state: Exclude<RunnerJobState, 'queued'> | 'lost' | 'released';
  claimedAt: Date | null;
  finishedAt: Date | null;
  deadline: Date;
  tracked: boolean;
  reportStatus: 'measured' | 'unavailable' | null;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  estimatedUsd: number;
  estimatedLines: number;
  zeroLines: number;
  unknownLines: number;
};

export type JobFactRow = {
  id: string;
  state: RunnerJobState;
  attempt: number;
  createdAt: Date;
  approvedAt: Date | null;
  approvedBy: string | null;
  pullRequest: string | null;
  check: 'passed' | 'failed' | 'skipped' | null;
};

export class RunnerFacts {
  static readonly UNREADABLE: { code: CloudErrorCode; message: string } = {
    code: 'runner.job-unreadable',
    message: 'No runner in this group could read this job. Update the runners and queue it again.',
  };

  static attemptCoverage(row: AttemptFactRow): RunnerAttemptCoverage {
    if (!row.tracked) return 'legacy';
    if (row.reportStatus === 'measured') return 'measured';
    if (row.reportStatus === 'unavailable') return 'missing';
    if (row.state === 'running') return 'pending';
    return 'not_reported';
  }

  static stopCategory(row: AttemptFactRow, job: Pick<JobFactRow, 'attempt' | 'check'>): RunnerStopCategory | undefined {
    switch (row.state) {
      case 'released':
        return undefined;
      case 'running':
        return 'running';
      case 'succeeded':
        return 'succeeded';
      case 'cancelled':
        return 'cancelled';
      case 'lost':
        return row.finishedAt && row.finishedAt.getTime() >= row.deadline.getTime() ? 'timed_out' : 'lease_lost';
      case 'failed':
        return row.attempt === job.attempt && job.check === 'failed' ? 'diff_check_failed' : 'agent_failed';
    }
  }

  private static attemptUsage(row: AttemptFactRow): UsageTotals | null {
    if (this.attemptCoverage(row) !== 'measured') return null;
    return {
      requests: row.requests,
      input: row.input,
      output: row.output,
      cacheRead: row.cacheRead,
      cacheWrite: row.cacheWrite,
      cost: {
        estimatedUsd: row.estimatedUsd,
        estimatedLines: row.estimatedLines,
        zeroLines: row.zeroLines,
        unknownLines: row.unknownLines,
      },
    };
  }

  static attempt(row: AttemptFactRow, job: Pick<JobFactRow, 'attempt' | 'check'>): RunnerAttemptFacts {
    return {
      attempt: row.attempt,
      runner: row.runner,
      state: row.state,
      claimedAt: row.claimedAt?.toISOString() ?? null,
      finishedAt: row.finishedAt?.toISOString() ?? null,
      stop: this.stopCategory(row, job),
      coverage: row.state === 'released' ? undefined : this.attemptCoverage(row),
      usage: row.state === 'released' ? null : this.attemptUsage(row),
    };
  }

  static outcomes(job: JobFactRow, last?: Pick<AttemptFactRow, 'attempt' | 'state'>): RunnerJobOutcomes {
    const unreadable = job.state === 'failed' && last?.attempt === job.attempt && last.state === 'released';
    return {
      diffValidation: job.check === 'passed' ? 'passed' : job.check === 'failed' ? 'failed' : 'not_run',
      tests: 'unavailable',
      approval: job.approvedAt ? { at: job.approvedAt.toISOString(), by: job.approvedBy ?? '' } : null,
      pullRequest: job.pullRequest,
      merge: 'unavailable',
      ...(unreadable ? { failure: RunnerFacts.UNREADABLE } : {}),
    } as const;
  }

  private static isApproved(job: JobFactRow): boolean {
    return !!job.approvedAt || !!job.pullRequest;
  }

  private static percentile(sorted: number[], p: number): number | null {
    if (!sorted.length) return null;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return sorted[index];
  }

  static timingOf(values: number[]) {
    const sorted = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
    return { samples: sorted.length, medianMs: this.percentile(sorted, 0.5), p90Ms: this.percentile(sorted, 0.9) };
  }

  private static emptySpend(): RunnerReliability['failedOrCancelled'] {
    return {
      jobs: 0,
      attempts: 0,
      measuredAttempts: 0,
      missingAttempts: 0,
      estimatedUsd: 0,
      unknownCostLines: 0,
    };
  }

  private static addSpend(spend: RunnerReliability['failedOrCancelled'], attempts: AttemptFactRow[]): void {
    spend.jobs += 1;
    for (const row of attempts) {
      const coverage = this.attemptCoverage(row);
      if (coverage === 'pending') continue;
      spend.attempts += 1;
      if (coverage === 'measured') {
        spend.measuredAttempts += 1;
        spend.estimatedUsd += row.estimatedUsd;
        spend.unknownCostLines += row.unknownLines;
      } else spend.missingAttempts += 1;
    }
  }

  static reliability(jobs: JobFactRow[], attempts: AttemptFactRow[]): RunnerReliability {
    const executed = attempts.filter((row) => row.state !== 'released');
    const byJob = new Map<string, AttemptFactRow[]>();
    for (const row of executed) {
      const list = byJob.get(row.jobId) ?? [];
      list.push(row);
      byJob.set(row.jobId, list);
    }
    const byState = { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 };
    const stops = new Map<RunnerStopCategory, number>();
    const queue: number[] = [];
    const run: number[] = [];
    const review: number[] = [];
    const approved = this.emptySpend();
    const failedOrCancelled = this.emptySpend();
    const awaitingApproval = this.emptySpend();
    let retriedJobs = 0;
    let legacyAttempts = 0;
    let diffPassed = 0;
    let diffFailed = 0;
    let approvedJobs = 0;
    let opened = 0;
    let approvedComplete = true;

    for (const job of jobs) {
      byState[job.state] += 1;
      const rows = (byJob.get(job.id) ?? []).sort((a, b) => a.attempt - b.attempt);
      if (rows.length > 1) retriedJobs += 1;
      if (job.check === 'passed') diffPassed += 1;
      if (job.check === 'failed') diffFailed += 1;
      if (job.pullRequest) opened += 1;
      for (const row of rows) {
        if (!row.tracked) legacyAttempts += 1;
        const category = this.stopCategory(row, job);
        if (category) stops.set(category, (stops.get(category) ?? 0) + 1);
        if (row.claimedAt && row.finishedAt) run.push(row.finishedAt.getTime() - row.claimedAt.getTime());
      }
      const first = rows[0];
      if (first?.attempt === 1 && first.claimedAt) queue.push(first.claimedAt.getTime() - job.createdAt.getTime());
      const last = rows.at(-1);
      if (job.approvedAt && last?.state === 'succeeded' && last.finishedAt)
        review.push(job.approvedAt.getTime() - last.finishedAt.getTime());
      if (this.isApproved(job)) {
        approvedJobs += 1;
        this.addSpend(approved, rows);
        if (!rows.length || rows.some((row) => this.attemptCoverage(row) !== 'measured' || row.unknownLines > 0))
          approvedComplete = false;
      } else if (job.state === 'failed' || job.state === 'cancelled') this.addSpend(failedOrCancelled, rows);
      else if (job.state === 'succeeded') this.addSpend(awaitingApproval, rows);
    }

    return {
      jobs: jobs.length,
      byState,
      attempts: executed.length,
      retriedJobs,
      legacyAttempts,
      stops: [...stops].map(([category, count]) => ({ category, attempts: count })),
      timing: { queue: this.timingOf(queue), run: this.timingOf(run), review: this.timingOf(review) },
      outcomes: {
        diffValidationPassed: diffPassed,
        diffValidationFailed: diffFailed,
        tests: 'unavailable',
        approved: approvedJobs,
        pullRequestsOpened: opened,
        merges: 'unavailable',
      },
      approved: {
        ...approved,
        perApprovedJobUsd:
          approvedJobs && (approvedComplete || approved.estimatedUsd > 0) ? approved.estimatedUsd / approvedJobs : null,
        numeratorComplete: approvedJobs > 0 && approvedComplete,
      },
      failedOrCancelled,
      awaitingApproval,
    };
  }
}
