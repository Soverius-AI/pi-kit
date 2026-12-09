import { Inject, Injectable } from '@nestjs/common';
import type { RunnerEnrollmentInput, RunnerGroupInput, RunnerRegistrationInput } from '@pi-kit/remote-protocol';
import { and, eq, gt, isNull, lte, not, or, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudReader, type CloudTransaction } from '../database/cloud-database';
import { RunnerJobRules } from './runner-job-rules';
import { runnerEnrollments, runnerGroups, runners } from './runners.schema';

@Injectable()
export class RunnerMachineRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async group(db: CloudReader, team: string, id: string) {
    const [row] = await db
      .select({
        id: runnerGroups.id,
        teamId: runnerGroups.teamId,
        name: runnerGroups.name,
        mode: runnerGroups.mode,
        repositories: runnerGroups.repositories,
        concurrency: runnerGroups.concurrency,
      })
      .from(runnerGroups)
      .where(and(eq(runnerGroups.id, id), eq(runnerGroups.teamId, team)));
    return row;
  }

  groups(team: string) {
    return this.database.query((db) =>
      db
        .select({
          id: runnerGroups.id,
          name: runnerGroups.name,
          mode: runnerGroups.mode,
          repositories: runnerGroups.repositories,
          concurrency: runnerGroups.concurrency,
        })
        .from(runnerGroups)
        .where(eq(runnerGroups.teamId, team))
        .orderBy(sql`lower(${runnerGroups.name})`, runnerGroups.id),
    );
  }

  machines(team: string) {
    return this.database.query((db) =>
      db
        .select({
          id: runners.id,
          groupId: runners.groupId,
          name: runners.name,
          platform: runners.platform,
          arch: runners.arch,
          labels: runners.labels,
          version: runners.version,
          lastSeen: runners.lastSeen,
          status: sql<string>`case when ${runners.revoked} then 'revoked' when ${runners.draining} then 'draining'
              when ${runners.lastSeen} < now() - ${RunnerJobRules.OFFLINE_AFTER_SECONDS} * interval '1 second'
                or ${runners.expiresAt} <= now() then 'offline'
              when ${runners.lastSeen} is null then 'waiting'
              when exists (select 1 from remote_runner_attempt a where a.runner_id=${runners.id}
                and a.state='running' and a.lease_until>now())
              then 'busy' else 'online' end`,
        })
        .from(runners)
        .innerJoin(runnerGroups, eq(runnerGroups.id, runners.groupId))
        .where(
          and(
            eq(runnerGroups.teamId, team),
            or(
              eq(runnerGroups.mode, 'machine'),
              gt(runners.expiresAt, sql`now() - ${RunnerJobRules.POOL_RUNNER_LISTED_DAYS} * interval '1 day'`),
            ),
          ),
        )
        .orderBy(sql`${runners.lastSeen} desc nulls first`)
        .limit(RunnerJobRules.RUNNER_LIST_LIMIT),
    );
  }

  async insertGroup(tx: CloudTransaction, id: string, team: string, input: RunnerGroupInput): Promise<boolean> {
    const [row] = await tx
      .insert(runnerGroups)
      .values({
        id,
        teamId: team,
        name: input.name,
        mode: input.mode,
        repositories: input.repositories,
        concurrency: input.concurrency,
      })
      .onConflictDoNothing({ target: [runnerGroups.teamId, runnerGroups.name] })
      .returning({ id: runnerGroups.id });
    return !!row;
  }

  async issueEnrollment(
    tx: CloudTransaction,
    group: string,
    digest: string,
    input: RunnerEnrollmentInput,
  ): Promise<Date> {
    await tx
      .delete(runnerEnrollments)
      .where(and(eq(runnerEnrollments.groupId, group), lte(runnerEnrollments.expiresAt, sql`now()`)));
    const [row] = await tx
      .insert(runnerEnrollments)
      .values({
        digest,
        groupId: group,
        name: input.name,
        platform: input.platform,
        arch: input.arch,
        labels: input.labels,
        expiresAt: sql`now() + ${RunnerJobRules.ENROLLMENT_MINUTES} * interval '1 minute'`,
      })
      .returning({ expiresAt: runnerEnrollments.expiresAt });
    return row.expiresAt;
  }

  async rotatePoolCredentials(
    tx: CloudTransaction,
    group: string,
    bootstrapDigest: string,
    metricsDigest: string,
  ): Promise<void> {
    await tx.update(runnerGroups).set({ bootstrapDigest, metricsDigest }).where(eq(runnerGroups.id, group));
  }

  async poolEnrollment(tx: CloudTransaction, pool: string, digest: string, name: string) {
    const groups = await tx
      .select({ id: runnerGroups.id, teamId: runnerGroups.teamId })
      .from(runnerGroups)
      .where(
        and(eq(runnerGroups.id, pool), eq(runnerGroups.mode, 'kubernetes'), eq(runnerGroups.bootstrapDigest, digest)),
      );
    return groups.map((group) => ({ ...group, name, labels: [] as string[], runnerId: null }));
  }

  machineEnrollment(tx: CloudTransaction, digest: string, input: RunnerRegistrationInput) {
    return tx
      .select({
        id: runnerGroups.id,
        teamId: runnerGroups.teamId,
        name: runnerEnrollments.name,
        labels: runnerEnrollments.labels,
        runnerId: runnerEnrollments.runnerId,
      })
      .from(runnerEnrollments)
      .innerJoin(runnerGroups, eq(runnerGroups.id, runnerEnrollments.groupId))
      .where(
        and(
          eq(runnerEnrollments.digest, digest),
          gt(runnerEnrollments.expiresAt, sql`now()`),
          eq(runnerEnrollments.platform, input.platform),
          eq(runnerEnrollments.arch, input.arch),
        ),
      )
      .for('update', { of: runnerEnrollments });
  }

  async registered(
    tx: CloudTransaction,
    match: { id: string } | { groupId: string },
    installation: string,
    digest: string,
  ): Promise<string | undefined> {
    const [existing] = await tx
      .select({ id: runners.id })
      .from(runners)
      .where(
        and(
          'id' in match ? eq(runners.id, match.id) : eq(runners.groupId, match.groupId),
          eq(runners.installation, installation),
          eq(runners.digest, digest),
          not(runners.revoked),
          'id' in match ? undefined : gt(runners.expiresAt, sql`now()`),
        ),
      );
    return existing?.id;
  }

  async insertRunner(
    tx: CloudTransaction,
    runner: {
      id: string;
      groupId: string;
      name: string;
      labels: string[];
      digest: string;
      pool: boolean;
      input: RunnerRegistrationInput;
    },
  ): Promise<boolean> {
    const { id, groupId, name, labels, digest, pool, input } = runner;
    const [row] = await tx
      .insert(runners)
      .values({
        id,
        groupId,
        installation: input.installation,
        name,
        platform: input.platform,
        arch: input.arch,
        labels,
        version: input.version,
        digest,
        expiresAt: pool ? sql`now() + ${RunnerJobRules.POOL_RUNNER_MINUTES} * interval '1 minute'` : null,
      })
      .onConflictDoNothing({ target: [runners.groupId, runners.installation] })
      .returning({ id: runners.id });
    return !!row;
  }

  async bindEnrollment(tx: CloudTransaction, digest: string, runnerId: string): Promise<void> {
    await tx.update(runnerEnrollments).set({ runnerId }).where(eq(runnerEnrollments.digest, digest));
  }

  async control(
    tx: CloudTransaction,
    team: string,
    id: string,
    action: 'drain' | 'resume' | 'revoke',
  ): Promise<boolean> {
    const [row] = await tx
      .update(runners)
      .set({ draining: action !== 'resume', revoked: action === 'revoke' })
      .from(runnerGroups)
      .where(
        and(
          eq(runners.groupId, runnerGroups.id),
          eq(runners.id, id),
          eq(runnerGroups.teamId, team),
          not(runners.revoked),
        ),
      )
      .returning({ id: runners.id });
    return !!row;
  }

  async pool(tx: CloudTransaction, group: string, metricsDigest: string) {
    const [match] = await tx
      .select({ teamId: runnerGroups.teamId, concurrency: runnerGroups.concurrency })
      .from(runnerGroups)
      .where(
        and(
          eq(runnerGroups.id, group),
          eq(runnerGroups.mode, 'kubernetes'),
          eq(runnerGroups.metricsDigest, metricsDigest),
        ),
      );
    return match;
  }

  async authorize(tx: CloudTransaction, digest: string) {
    const [runner] = await tx
      .select({
        id: runners.id,
        name: runners.name,
        groupId: runners.groupId,
        teamId: runnerGroups.teamId,
        concurrency: runnerGroups.concurrency,
        labels: runners.labels,
        draining: runners.draining,
      })
      .from(runners)
      .innerJoin(runnerGroups, eq(runnerGroups.id, runners.groupId))
      .where(
        and(
          eq(runners.digest, digest),
          not(runners.revoked),
          or(isNull(runners.expiresAt), gt(runners.expiresAt, sql`now()`)),
        ),
      )
      .for('update', { of: runners });
    return runner;
  }

  async lockGroup(tx: CloudTransaction, groupId: string): Promise<void> {
    await tx.select({ id: runnerGroups.id }).from(runnerGroups).where(eq(runnerGroups.id, groupId)).for('update');
  }

  async seen(tx: CloudTransaction, runnerId: string): Promise<void> {
    await tx
      .update(runners)
      .set({ lastSeen: sql`now()` })
      .where(eq(runners.id, runnerId));
  }
}
