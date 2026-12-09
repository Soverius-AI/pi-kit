import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudReader } from '../database/cloud-database';
import type { JobFactRow } from './runner-facts';
import { RunnerJobRules } from './runner-job-rules';
import { runnerAttempts, runnerGroups, runnerJobs, runners } from './runners.schema';

export type RunnerJobFilter = { from: string; to: string; actor?: string; project?: string; limit: number };
export type RunnerAttemptRow = {
  jobId: string;
  attempt: number;
  runner: string;
  state: (typeof runnerAttempts.$inferSelect)['state'];
  claimedAt: Date | null;
  finishedAt: Date | null;
  deadline: Date;
};

@Injectable()
export class RunnerReportRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  recentJobs(team: string) {
    return this.database.query((db) =>
      db
        .select({
          id: runnerJobs.id,
          spec: runnerJobs.spec,
          state: runnerJobs.state,
          attempt: runnerJobs.attempt,
          createdAt: runnerJobs.createdAt,
          pullRequest: runnerJobs.pullRequest,
        })
        .from(runnerJobs)
        .innerJoin(runnerGroups, eq(runnerGroups.id, runnerJobs.groupId))
        .where(eq(runnerGroups.teamId, team))
        .orderBy(desc(runnerJobs.createdAt), runnerJobs.id)
        .limit(RunnerJobRules.JOB_LIST_LIMIT),
    );
  }

  async attempts(db: CloudReader, team: string, jobIds: string[]): Promise<RunnerAttemptRow[]> {
    if (!jobIds.length) return [];
    return db
      .select({
        jobId: runnerAttempts.jobId,
        attempt: runnerAttempts.number,
        runner: runners.name,
        state: runnerAttempts.state,
        claimedAt: runnerAttempts.claimedAt,
        finishedAt: runnerAttempts.finishedAt,
        deadline: runnerAttempts.deadline,
      })
      .from(runnerAttempts)
      .innerJoin(runnerJobs, eq(runnerJobs.id, runnerAttempts.jobId))
      .innerJoin(runnerGroups, and(eq(runnerGroups.id, runnerJobs.groupId), eq(runnerGroups.teamId, team)))
      .innerJoin(runners, eq(runners.id, runnerAttempts.runnerId))
      .where(inArray(runnerAttempts.jobId, jobIds))
      .orderBy(runnerAttempts.jobId, runnerAttempts.number);
  }

  runningAttempts(db: CloudReader, team: string): Promise<{ jobId: string; attempt: number }[]> {
    return db
      .select({ jobId: runnerAttempts.jobId, attempt: runnerAttempts.number })
      .from(runnerAttempts)
      .innerJoin(runnerJobs, eq(runnerJobs.id, runnerAttempts.jobId))
      .innerJoin(runnerGroups, and(eq(runnerGroups.id, runnerJobs.groupId), eq(runnerGroups.teamId, team)))
      .where(eq(runnerAttempts.state, 'running'));
  }

  jobFacts(db: CloudReader, team: string, filter: RunnerJobFilter): Promise<JobFactRow[]> {
    return db
      .select({
        id: runnerJobs.id,
        state: runnerJobs.state,
        attempt: runnerJobs.attempt,
        createdAt: runnerJobs.createdAt,
        approvedAt: runnerJobs.approvedAt,
        approvedBy: runnerJobs.approvedBy,
        pullRequest: runnerJobs.pullRequest,
        check: sql<JobFactRow['check']>`${runnerJobs.result}->>'check'`,
      })
      .from(runnerJobs)
      .innerJoin(runnerGroups, eq(runnerGroups.id, runnerJobs.groupId))
      .where(
        and(
          eq(runnerGroups.teamId, team),
          sql`${runnerJobs.createdAt} >= (${filter.from}::date)::timestamp at time zone 'UTC'`,
          sql`${runnerJobs.createdAt} < ((${filter.to}::date) + 1)::timestamp at time zone 'UTC'`,
          filter.actor === undefined ? undefined : eq(runnerJobs.requester, filter.actor),
          filter.project ? sql`${runnerJobs.spec}->>'repository'=${filter.project}` : undefined,
        ),
      )
      .orderBy(desc(runnerJobs.createdAt), runnerJobs.id)
      .limit(filter.limit);
  }
}
