import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_REMOTE_HOST_POLICY,
  RemoteHostPolicySchema,
  type RemoteHostPolicy,
  type RemoteSkillInstall,
} from '@pi-kit/remote-protocol';
import { and, eq, exists, gt, ne, or, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudReader, type CloudTransaction } from '../database/cloud-database';
import { HostPolicy } from './host-policy';
import type { SkillPolicyState } from './skill-policy';
import { teamHosts, teamKeys, teams } from './teams.schema';

export type SealedKey = { provider: string; encrypted: string };
type RunPolicy = SkillPolicyState & { keys: SealedKey[]; workspaceReady: boolean; acpAllowed?: boolean };

@Injectable()
export class TeamPolicyRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async skillPolicy(teamId: string, tx?: CloudTransaction): Promise<SkillPolicyState> {
    const [policy] = await this.database.query(
      (db) =>
        db
          .select({ requiredSkills: teams.requiredSkills, skillInstalls: teams.requiredSkillInstalls })
          .from(teams)
          .where(eq(teams.id, teamId)),
      tx,
    );
    return policy ?? { requiredSkills: [], skillInstalls: [] };
  }

  async saveSkills(
    tx: CloudTransaction,
    teamId: string,
    requiredSkills: string[],
    requiredSkillInstalls: RemoteSkillInstall[],
  ): Promise<boolean> {
    const [updated] = await tx
      .update(teams)
      .set({ requiredSkills, requiredSkillInstalls, hostPolicyRevision: sql`${teams.hostPolicyRevision} + 1` })
      .where(
        and(
          eq(teams.id, teamId),
          or(ne(teams.requiredSkills, requiredSkills), ne(teams.requiredSkillInstalls, requiredSkillInstalls)),
        ),
      )
      .returning({ id: teams.id });
    return !!updated;
  }

  async hostPolicy(teamId: string): Promise<RemoteHostPolicy> {
    const [row] = await this.database.query((db) =>
      db.select({ policy: teams.hostPolicy }).from(teams).where(eq(teams.id, teamId)),
    );
    return RemoteHostPolicySchema.parse({ ...DEFAULT_REMOTE_HOST_POLICY, ...row?.policy });
  }

  async saveHostPolicy(tx: CloudTransaction, teamId: string, policy: RemoteHostPolicy): Promise<boolean> {
    const saved = JSON.stringify(policy);
    const [updated] = await tx
      .update(teams)
      .set({ hostPolicy: policy, hostPolicyRevision: sql`${teams.hostPolicyRevision} + 1` })
      .where(
        and(
          eq(teams.id, teamId),
          sql`(${JSON.stringify(DEFAULT_REMOTE_HOST_POLICY)}::jsonb || ${teams.hostPolicy}) <> ${saved}::jsonb`,
        ),
      )
      .returning({ id: teams.id });
    return !!updated;
  }

  async keyProviders(teamId: string): Promise<string[]> {
    const rows = await this.database.query((db) =>
      db
        .select({ provider: teamKeys.provider })
        .from(teamKeys)
        .where(eq(teamKeys.teamId, teamId))
        .orderBy(teamKeys.provider),
    );
    return rows.map(({ provider }) => provider);
  }

  async runPolicy(teamId: string, tx?: CloudTransaction, host?: string): Promise<RunPolicy> {
    const [policy] = await this.database.query(
      (db) =>
        db
          .select({
            requiredSkills: teams.requiredSkills,
            skillInstalls: teams.requiredSkillInstalls,
            keys: sql<SealedKey[]>`coalesce((
              select jsonb_agg(jsonb_build_object('provider', k.provider, 'encrypted', k.encrypted))
              from remote_team_key k where k.team_id=${teams.id}), '[]'::jsonb)`,
            acpAllowed: sql<boolean>`coalesce((${teams.hostPolicy}->>'acpAllowed')::boolean,false)`,
            workspaceReady: host ? sql<boolean>`${this.confirmedHost(db, host)}` : sql<boolean>`false`,
          })
          .from(teams)
          .where(eq(teams.id, teamId)),
      tx,
    );
    return policy ?? { requiredSkills: [], skillInstalls: [], keys: [], workspaceReady: false };
  }

  async saveKey(tx: CloudTransaction, teamId: string, provider: string, encrypted: string): Promise<void> {
    await tx
      .insert(teamKeys)
      .values({ teamId, provider, encrypted })
      .onConflictDoUpdate({ target: [teamKeys.teamId, teamKeys.provider], set: { encrypted } });
  }

  async deleteKey(tx: CloudTransaction, teamId: string, provider: string): Promise<boolean> {
    const [removed] = await tx
      .delete(teamKeys)
      .where(and(eq(teamKeys.teamId, teamId), eq(teamKeys.provider, provider)))
      .returning({ provider: teamKeys.provider });
    return !!removed;
  }

  lockKeys(tx: CloudTransaction, teamId: string): Promise<SealedKey[]> {
    return tx
      .select({ provider: teamKeys.provider, encrypted: teamKeys.encrypted })
      .from(teamKeys)
      .where(eq(teamKeys.teamId, teamId))
      .orderBy(teamKeys.provider)
      .for('update');
  }

  async archiveSessions(teamId: string): Promise<boolean | undefined> {
    const [row] = await this.database.query((db) =>
      db.select({ enabled: teams.archiveSessions }).from(teams).where(eq(teams.id, teamId)),
    );
    return row?.enabled;
  }

  async saveArchiveSessions(tx: CloudTransaction, teamId: string, enabled: boolean): Promise<boolean> {
    const [updated] = await tx
      .update(teams)
      .set({ archiveSessions: enabled })
      .where(and(eq(teams.id, teamId), ne(teams.archiveSessions, enabled)))
      .returning({ id: teams.id });
    return !!updated;
  }

  private confirmedHost(db: CloudReader, host: string) {
    return exists(
      db
        .select({ id: teamHosts.id })
        .from(teamHosts)
        .where(
          and(
            eq(teamHosts.id, host),
            eq(teamHosts.teamId, teams.id),
            eq(teamHosts.appliedPolicyRevision, teams.hostPolicyRevision),
            gt(teamHosts.policyConfirmedAt, sql`now() - ${HostPolicy.RECEIPT_MAX_AGE_MS / 1000} * interval '1 second'`),
          ),
        ),
    );
  }
}
