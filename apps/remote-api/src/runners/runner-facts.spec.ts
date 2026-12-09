import { expect, it } from 'vitest';
import { RunnerFacts, type AttemptFactRow, type JobFactRow } from './runner-facts';

const t = (minutes: number) => new Date(Date.UTC(2026, 10, 2, 10, minutes));
const attempt = (patch: Partial<AttemptFactRow>): AttemptFactRow => ({
  jobId: 'job-1',
  attempt: 1,
  runner: 'lab',
  state: 'succeeded',
  claimedAt: t(1),
  finishedAt: t(6),
  deadline: t(31),
  tracked: true,
  reportStatus: 'measured',
  requests: 2,
  input: 100,
  output: 10,
  cacheRead: 0,
  cacheWrite: 0,
  estimatedUsd: 0.5,
  estimatedLines: 1,
  zeroLines: 0,
  unknownLines: 0,
  ...patch,
});
const job = (patch: Partial<JobFactRow>): JobFactRow => ({
  id: 'job-1',
  state: 'succeeded',
  attempt: 1,
  createdAt: t(0),
  approvedAt: null,
  approvedBy: null,
  pullRequest: null,
  check: 'passed',
  ...patch,
});

it('distinguishes legacy attempts, unreported attempts and pending ones from measured usage', () => {
  expect(RunnerFacts.attemptCoverage(attempt({ tracked: false, reportStatus: null }))).toBe('legacy');
  expect(RunnerFacts.attemptCoverage(attempt({ reportStatus: null, state: 'lost' }))).toBe('not_reported');
  expect(RunnerFacts.attemptCoverage(attempt({ reportStatus: null, state: 'running' }))).toBe('pending');
  expect(RunnerFacts.attemptCoverage(attempt({ reportStatus: 'unavailable' }))).toBe('missing');
  expect(RunnerFacts.attemptCoverage(attempt({}))).toBe('measured');
});

it('only labels the latest failed attempt with a failed diff check as a diff validation failure', () => {
  const failedJob = job({ state: 'failed', attempt: 2, check: 'failed' });
  expect(RunnerFacts.stopCategory(attempt({ attempt: 2, state: 'failed' }), failedJob)).toBe('diff_check_failed');
  expect(RunnerFacts.stopCategory(attempt({ attempt: 1, state: 'failed' }), failedJob)).toBe('agent_failed');
  expect(RunnerFacts.stopCategory(attempt({ state: 'lost', finishedAt: t(31) }), failedJob)).toBe('timed_out');
  expect(RunnerFacts.stopCategory(attempt({ state: 'lost', finishedAt: t(3) }), failedJob)).toBe('lease_lost');
});

it('counts retries in the cost per approved job and flags an incomplete numerator', () => {
  const approved = job({ attempt: 2, approvedAt: t(20), approvedBy: 'owner', pullRequest: 'https://x/pull/1' });
  const complete = RunnerFacts.reliability(
    [approved],
    [attempt({ state: 'lost', finishedAt: t(3) }), attempt({ attempt: 2, claimedAt: t(4), finishedAt: t(9) })],
  );
  expect(complete.approved).toMatchObject({ jobs: 1, attempts: 2, measuredAttempts: 2, numeratorComplete: true });
  expect(complete.approved.perApprovedJobUsd).toBe(1);
  expect(complete.retriedJobs).toBe(1);
  expect(complete.timing.review.medianMs).toBe(11 * 60_000);
  expect(complete.outcomes).toMatchObject({
    approved: 1,
    pullRequestsOpened: 1,
    tests: 'unavailable',
    merges: 'unavailable',
  });

  const partial = RunnerFacts.reliability(
    [approved],
    [
      attempt({ state: 'lost', reportStatus: null, finishedAt: t(3), estimatedUsd: 0, estimatedLines: 0 }),
      attempt({ attempt: 2, unknownLines: 1 }),
    ],
  );
  expect(partial.approved).toMatchObject({ missingAttempts: 1, unknownCostLines: 1, numeratorComplete: false });
});

it('keeps failed and unapproved spend apart from approved spend', () => {
  const report = RunnerFacts.reliability(
    [job({ id: 'a', state: 'failed', check: 'failed' }), job({ id: 'b' })],
    [attempt({ jobId: 'a', state: 'failed' }), attempt({ jobId: 'b' })],
  );
  expect(report.approved.jobs).toBe(0);
  expect(report.approved.perApprovedJobUsd).toBeNull();
  expect(report.failedOrCancelled).toMatchObject({ jobs: 1, estimatedUsd: 0.5 });
  expect(report.awaitingApproval).toMatchObject({ jobs: 1, estimatedUsd: 0.5 });
  expect(report.outcomes.diffValidationFailed).toBe(1);
});

it('shows a released attempt in the history of its job without a stop reason, coverage or usage', () => {
  const released = attempt({ state: 'released', tracked: false, reportStatus: null, finishedAt: t(1) });
  expect(RunnerFacts.attempt(released, job({ attempt: 2 }))).toEqual({
    attempt: 1,
    runner: 'lab',
    state: 'released',
    claimedAt: t(1).toISOString(),
    finishedAt: t(1).toISOString(),
    stop: undefined,
    coverage: undefined,
    usage: null,
  });
});

it('counts no released attempt as a retry, a stop, run time or spend', () => {
  const approved = job({ attempt: 2, approvedAt: t(20), approvedBy: 'owner' });
  const released = attempt({ state: 'released', tracked: false, reportStatus: null, finishedAt: t(1) });
  const report = RunnerFacts.reliability([approved], [released, attempt({ attempt: 2 })]);
  expect(report).toMatchObject({ jobs: 1, attempts: 1, retriedJobs: 0, legacyAttempts: 0 });
  expect(report.stops).toEqual([{ category: 'succeeded', attempts: 1 }]);
  expect(report.timing.run).toMatchObject({ samples: 1, medianMs: 5 * 60_000 });
  expect(report.approved).toMatchObject({ attempts: 1, measuredAttempts: 1, missingAttempts: 0 });
  expect(report.approved.numeratorComplete).toBe(true);
});

it('names the reason of a job that failed because its last attempt was released', () => {
  const unread = job({ state: 'failed', attempt: 2, check: null });
  expect(RunnerFacts.outcomes(unread, attempt({ attempt: 2, state: 'released' })).failure).toEqual({
    code: 'runner.job-unreadable',
    message: 'No runner in this group could read this job. Update the runners and queue it again.',
  });
  expect(RunnerFacts.outcomes(unread, attempt({ attempt: 2, state: 'lost' })).failure).toBeUndefined();
  expect(RunnerFacts.outcomes(unread, attempt({ attempt: 1, state: 'released' })).failure).toBeUndefined();
  expect(RunnerFacts.outcomes(job({ state: 'queued' }), attempt({ state: 'released' })).failure).toBeUndefined();
  expect(RunnerFacts.outcomes(unread).failure).toBeUndefined();
});
