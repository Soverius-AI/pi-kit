import { Inject, Injectable } from '@nestjs/common';
import {
  RUNNER_JOB_TIMEOUT_MS,
  type RunnerJobInput,
  type RunnerLease,
  type RunnerResult,
} from '@pi-kit/remote-protocol';
import {
  and,
  count,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  not,
  notExists,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { CloudDatabase, type CloudReader, type CloudTransaction } from '../database/cloud-database';
import { RunnerJobRules, type ReleaseOutlook } from './runner-job-rules';
import { runnerAttempts, runnerGroups, runnerJobs, runners } from './runners.schema';

type StoredResult = Omit<RunnerResult, 'usage'>;
type AuthorizedRunner = { id: string; groupId: string; labels: string[]; concurrency: number };

@Injectable()
export class RunnerQueueRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async insertJob(
    tx: CloudTransaction,
    id: string,
    groupId: string,
    requester: string,
    spec: RunnerJobInput,
  ): Promise<boolean> {
    const [created] = await tx
      .insert(runnerJobs)
      .values({ id, groupId, requester, requestId: spec.requestId, spec })
      .onConflictDoNothing({ target: [runnerJobs.groupId, runnerJobs.requestId] })
      .returning({ id: runnerJobs.id });
    return !!created;
  }

  async sameRequest(tx: CloudTransaction, groupId: string, requester: string, spec: RunnerJobInput) {
    const [previous] = await tx
      .select({ id: runnerJobs.id })
      .from(runnerJobs)
      .where(
        and(
          eq(runnerJobs.groupId, groupId),
          eq(runnerJobs.requestId, spec.requestId),
          eq(runnerJobs.requester, requester),
          eq(runnerJobs.spec, spec),
        ),
      );
    return previous;
  }

  async job(db: CloudReader, team: string, id: string) {
    const [job] = await db
      .select({
        id: runnerJobs.id,
        groupId: runnerJobs.groupId,
        requester: runnerJobs.requester,
        spec: runnerJobs.spec,
        state: runnerJobs.state,
        attempt: runnerJobs.attempt,
        createdAt: runnerJobs.createdAt,
        pullRequest: runnerJobs.pullRequest,
        result: runnerJobs.result,
        approvedAt: runnerJobs.approvedAt,
        approvedBy: runnerJobs.approvedBy,
      })
      .from(runnerJobs)
      .innerJoin(runnerGroups, eq(runnerGroups.id, runnerJobs.groupId))
      .where(and(eq(runnerJobs.id, id), eq(runnerGroups.teamId, team)));
    return job;
  }

  async queueDepth(tx: CloudTransaction, group: string, concurrency: number) {
    const [row] = await tx
      .select({
        queue: sql<number>`least(
            count(*) filter (where ${runnerJobs.state}='queued'),
            greatest(0, ${concurrency} - count(*) filter (where ${runnerJobs.state}='running'))
          )::int`,
      })
      .from(runnerJobs)
      .where(and(eq(runnerJobs.groupId, group), inArray(runnerJobs.state, ['queued', 'running'])));
    return row;
  }

  async nextJob(tx: CloudTransaction, runner: AuthorizedRunner) {
    const active = alias(runnerJobs, 'active');
    const [job] = await tx
      .select({
        id: runnerJobs.id,
        spec: runnerJobs.spec,
        attempt: runnerJobs.attempt,
        requester: runnerJobs.requester,
      })
      .from(runnerJobs)
      .where(
        and(
          eq(runnerJobs.groupId, runner.groupId),
          eq(runnerJobs.state, 'queued'),
          notExists(
            tx
              .select({ job: runnerAttempts.jobId })
              .from(runnerAttempts)
              .where(and(eq(runnerAttempts.runnerId, runner.id), eq(runnerAttempts.state, 'running'))),
          ),
          lt(
            sql`(${tx
              .select({ running: count() })
              .from(active)
              .where(and(eq(active.groupId, runnerJobs.groupId), eq(active.state, 'running')))})`,
            runner.concurrency,
          ),
          this.neverReleasedBy(tx, runner.id),
          this.labelsWithin(sql`${sql.param(runner.labels, runners.labels)}::text[]`),
        ),
      )
      .orderBy(runnerJobs.createdAt, runnerJobs.id)
      .limit(1)
      .for('update', { skipLocked: true });
    return job;
  }

  async startAttempt(
    tx: CloudTransaction,
    jobId: string,
    attempt: number,
    runnerId: string,
    leaseMs: number,
  ): Promise<void> {
    await tx.insert(runnerAttempts).values({
      jobId,
      number: attempt,
      runnerId,
      leaseUntil: sql`now() + ${leaseMs} * interval '1 millisecond'`,
      deadline: sql`now() + ${RUNNER_JOB_TIMEOUT_MS} * interval '1 millisecond'`,
      claimedAt: sql`now()`,
    });
    await tx.update(runnerJobs).set({ state: 'running', attempt }).where(eq(runnerJobs.id, jobId));
  }

  async extendLease(
    tx: CloudTransaction,
    jobId: string,
    attempt: number,
    runnerId: string,
    leaseMs: number,
  ): Promise<boolean> {
    const [lease] = await tx
      .update(runnerAttempts)
      .set({
        leaseUntil: sql`least(${runnerAttempts.deadline}, now() + ${leaseMs} * interval '1 millisecond')`,
      })
      .where(this.ownedAttempt(jobId, attempt, runnerId))
      .returning({ job: runnerAttempts.jobId });
    return !!lease;
  }

  async finishAttempt(
    tx: CloudTransaction,
    jobId: string,
    attempt: number,
    runnerId: string,
    status: StoredResult['status'],
  ): Promise<boolean> {
    const [finished] = await tx
      .update(runnerAttempts)
      .set({ state: status, finishedAt: this.finishedNow() })
      .where(this.ownedAttempt(jobId, attempt, runnerId))
      .returning({ job: runnerAttempts.jobId });
    return !!finished;
  }

  async accepted(
    tx: CloudTransaction,
    jobId: string,
    attempt: number,
    runnerId: string,
    result: StoredResult,
  ): Promise<boolean> {
    const [accepted] = await tx
      .select({ job: runnerAttempts.jobId })
      .from(runnerAttempts)
      .innerJoin(runnerJobs, eq(runnerJobs.id, runnerAttempts.jobId))
      .where(
        and(
          eq(runnerAttempts.jobId, jobId),
          eq(runnerAttempts.number, attempt),
          eq(runnerAttempts.runnerId, runnerId),
          eq(runnerJobs.attempt, runnerAttempts.number),
          eq(runnerJobs.result, result),
        ),
      );
    return !!accepted;
  }

  async saveResult(tx: CloudTransaction, jobId: string, result: StoredResult): Promise<boolean> {
    const [saved] = await tx
      .update(runnerJobs)
      .set({ state: result.status, result })
      .where(and(eq(runnerJobs.id, jobId), eq(runnerJobs.state, 'running')))
      .returning({ id: runnerJobs.id });
    return !!saved;
  }

  async expireLeases(tx: CloudTransaction, runnerId: string): Promise<void> {
    await tx
      .update(runnerAttempts)
      .set({ leaseUntil: sql`now()` })
      .where(and(eq(runnerAttempts.runnerId, runnerId), eq(runnerAttempts.state, 'running')));
  }

  async reap(db: CloudReader, team: string, group?: string): Promise<void> {
    await this.requeue(
      db,
      'lost',
      and(
        eq(runnerGroups.teamId, team),
        group ? eq(runnerGroups.id, group) : undefined,
        lte(runnerAttempts.leaseUntil, sql`now()`),
      ),
    );
  }

  reapTeam(team: string): Promise<void> {
    return this.database.query((db) => this.reap(db, team));
  }

  async release(tx: CloudTransaction, runnerId: string, lease?: RunnerLease) {
    const [released] = await this.requeue(
      tx,
      'released',
      lease
        ? this.ownedAttempt(lease.id, lease.attempt, runnerId)
        : and(eq(runnerAttempts.runnerId, runnerId), gt(runnerAttempts.leaseUntil, sql`now()`)),
    );
    return released;
  }

  async released(tx: CloudTransaction, jobId: string, attempt: number, runnerId: string): Promise<boolean> {
    const [released] = await tx
      .select({ job: runnerAttempts.jobId })
      .from(runnerAttempts)
      .where(
        and(
          eq(runnerAttempts.jobId, jobId),
          eq(runnerAttempts.number, attempt),
          eq(runnerAttempts.runnerId, runnerId),
          eq(runnerAttempts.state, 'released'),
        ),
      );
    return !!released;
  }

  async releaseOutlook(tx: CloudTransaction, jobId: string): Promise<ReleaseOutlook> {
    const released = await tx.$count(
      runnerAttempts,
      and(eq(runnerAttempts.jobId, jobId), eq(runnerAttempts.state, 'released')),
    );
    const [{ readers }] = await tx
      .select({ readers: count() })
      .from(runners)
      .innerJoin(runnerJobs, eq(runnerJobs.groupId, runners.groupId))
      .where(
        and(
          eq(runnerJobs.id, jobId),
          not(runners.revoked),
          or(isNull(runners.expiresAt), gt(runners.expiresAt, sql`now()`)),
          this.neverReleasedBy(tx, runners.id),
          this.labelsWithin(sql`${runners.labels}`),
        ),
      );
    return { released, readers };
  }

  async failUnreadable(tx: CloudTransaction, jobId: string): Promise<void> {
    await tx
      .update(runnerJobs)
      .set({ state: 'failed' })
      .where(and(eq(runnerJobs.id, jobId), eq(runnerJobs.state, 'queued')));
  }

  async cancel(tx: CloudTransaction, jobId: string): Promise<boolean> {
    await tx
      .update(runnerAttempts)
      .set({ state: 'cancelled', finishedAt: this.finishedNow() })
      .where(and(eq(runnerAttempts.jobId, jobId), eq(runnerAttempts.state, 'running')));
    const [cancelled] = await tx
      .update(runnerJobs)
      .set({ state: 'cancelled' })
      .where(and(eq(runnerJobs.id, jobId), inArray(runnerJobs.state, ['queued', 'running'])))
      .returning({ id: runnerJobs.id });
    return !!cancelled;
  }

  async claimPublication(tx: CloudTransaction, jobId: string, claim: string, actor: string): Promise<boolean> {
    const [updated] = await tx
      .update(runnerJobs)
      .set({
        publishClaim: claim,
        publishClaimedAt: sql`now()`,
        approvedAt: sql`coalesce(${runnerJobs.approvedAt}, now())`,
        approvedBy: sql`coalesce(${runnerJobs.approvedBy}, ${actor})`,
      })
      .where(
        and(
          eq(runnerJobs.id, jobId),
          isNull(runnerJobs.pullRequest),
          or(
            isNull(runnerJobs.publishClaimedAt),
            lt(runnerJobs.publishClaimedAt, sql`now() - ${RunnerJobRules.PUBLISH_CLAIM_MINUTES} * interval '1 minute'`),
          ),
        ),
      )
      .returning({ id: runnerJobs.id });
    return !!updated;
  }

  async releasePublication(tx: CloudTransaction, jobId: string, claim: string, url?: string): Promise<boolean> {
    const [row] = await tx
      .update(runnerJobs)
      .set({ pullRequest: url ?? null, publishClaim: null, publishClaimedAt: null })
      .where(and(eq(runnerJobs.id, jobId), eq(runnerJobs.publishClaim, claim)))
      .returning({ id: runnerJobs.id });
    return !!row;
  }

  private requeue(db: CloudReader, end: 'lost' | 'released', ending: SQL | undefined) {
    const spent = alias(runnerAttempts, 'spent');
    const spentAttempts = db
      .select({ attempts: count() })
      .from(spent)
      .where(and(eq(spent.jobId, runnerJobs.id), ne(spent.state, 'released')));
    const ended = db.$with('ended').as(
      db
        .update(runnerAttempts)
        .set({
          state: end,
          finishedAt: sql`case when ${runnerAttempts.claimedAt} is null then null
            else least(${runnerAttempts.leaseUntil}, now()) end`,
        })
        .from(runnerJobs)
        .innerJoin(runnerGroups, eq(runnerJobs.groupId, runnerGroups.id))
        .where(and(eq(runnerAttempts.jobId, runnerJobs.id), eq(runnerAttempts.state, 'running'), ending))
        .returning({ jobId: runnerAttempts.jobId, number: runnerAttempts.number }),
    );
    return db
      .with(ended)
      .update(runnerJobs)
      .set({
        state:
          end === 'released'
            ? 'queued'
            : sql`case when (${spentAttempts}) >= ${RunnerJobRules.MAX_ATTEMPTS} then 'failed' else 'queued' end`,
      })
      .from(ended)
      .where(and(eq(runnerJobs.id, ended.jobId), eq(runnerJobs.attempt, ended.number), eq(runnerJobs.state, 'running')))
      .returning({ jobId: runnerJobs.id, attempt: runnerJobs.attempt });
  }

  private neverReleasedBy(db: CloudReader, runner: SQLWrapper | string): SQL {
    const refused = alias(runnerAttempts, 'refused');
    return notExists(
      db
        .select({ job: refused.jobId })
        .from(refused)
        .where(and(eq(refused.jobId, runnerJobs.id), eq(refused.runnerId, runner), eq(refused.state, 'released'))),
    );
  }

  private labelsWithin(labels: SQL): SQL {
    return sql`not exists (select 1 from jsonb_array_elements_text(${runnerJobs.spec}->'labels') label
      where not (label = any(${labels})))`;
  }

  private ownedAttempt(job: string, attempt: number, runner: string): SQL | undefined {
    return and(
      eq(runnerAttempts.jobId, job),
      eq(runnerAttempts.number, attempt),
      eq(runnerAttempts.runnerId, runner),
      eq(runnerAttempts.state, 'running'),
      gt(runnerAttempts.leaseUntil, sql`now()`),
    );
  }

  private finishedNow(): SQL {
    return sql`case when ${runnerAttempts.claimedAt} is null then null else now() end`;
  }
}
