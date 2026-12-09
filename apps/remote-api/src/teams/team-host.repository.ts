import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_REMOTE_HOST_POLICY,
  RemoteHostPolicySchema,
  type RemoteTeamRole,
  type RemoteVersionedHostPolicy,
} from '@pi-kit/remote-protocol';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudReader, type CloudTransaction } from '../database/cloud-database';
import type { HostPolicyRecord } from './host-policy';
import { teamHosts, teamMembers, teams } from './teams.schema';

export type ManagedHost = { id: string; teamId: string; name: string };
type HostWithPolicy = ManagedHost & HostPolicyRecord;

@Injectable()
export class TeamHostRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async visibleHosts(subject: string): Promise<HostWithPolicy[]> {
    return this.database.query((db) =>
      this.hostsWithPolicy(db)
        .innerJoin(teamMembers, eq(teamMembers.teamId, teamHosts.teamId))
        .where(eq(teamMembers.subject, subject))
        .orderBy(sql`lower(${teamHosts.name})`, teamHosts.id),
    );
  }

  async hosts(teamId: string): Promise<HostWithPolicy[]> {
    return this.database.query((db) =>
      this.hostsWithPolicy(db)
        .where(eq(teamHosts.teamId, teamId))
        .orderBy(sql`lower(${teamHosts.name})`, teamHosts.id),
    );
  }

  async insertHost(tx: CloudTransaction, host: ManagedHost & { keyDigest: string }): Promise<void> {
    await tx.insert(teamHosts).values(host);
  }

  async deleteHost(tx: CloudTransaction, id: string, teamId: string): Promise<boolean> {
    const [removed] = await tx
      .delete(teamHosts)
      .where(and(eq(teamHosts.id, id), eq(teamHosts.teamId, teamId)))
      .returning({ id: teamHosts.id });
    return !!removed;
  }

  async hostExists(id: string): Promise<boolean> {
    const [host] = await this.database.query((db) =>
      db.select({ id: teamHosts.id }).from(teamHosts).where(eq(teamHosts.id, id)),
    );
    return !!host;
  }

  async hostWithKey(id: string, digest: string): Promise<ManagedHost | undefined> {
    if (!this.database.enabled) return;
    const [result] = await this.database.query((db) =>
      db
        .select({ id: teamHosts.id, teamId: teamHosts.teamId, name: teamHosts.name })
        .from(teamHosts)
        .where(and(eq(teamHosts.id, id), eq(teamHosts.keyDigest, digest))),
    );
    return result;
  }

  async hostAccess(id: string, subject: string): Promise<(ManagedHost & { role: RemoteTeamRole }) | undefined> {
    const [result] = await this.database.query((db) =>
      db
        .select({ id: teamHosts.id, teamId: teamHosts.teamId, name: teamHosts.name, role: teamMembers.role })
        .from(teamHosts)
        .innerJoin(teamMembers, eq(teamMembers.teamId, teamHosts.teamId))
        .where(and(eq(teamHosts.id, id), eq(teamMembers.subject, subject))),
    );
    return result;
  }

  async hostRecipients(hostIds: readonly string[], roles: RemoteTeamRole[]) {
    if (!hostIds.length) return [];
    return this.database.query((db) =>
      db
        .select({ host: teamHosts.id, team: teamHosts.teamId, subject: teamMembers.subject })
        .from(teamHosts)
        .innerJoin(teamMembers, and(eq(teamMembers.teamId, teamHosts.teamId), inArray(teamMembers.role, roles)))
        .where(inArray(teamHosts.id, [...hostIds])),
    );
  }

  async policyForHost(id: string, keyDigest: string): Promise<RemoteVersionedHostPolicy | undefined> {
    if (!this.database.enabled) return;
    const [row] = await this.database.query((db) =>
      db
        .select({
          policy: teams.hostPolicy,
          revision: teams.hostPolicyRevision,
          requiredSkills: teams.requiredSkills,
          skillInstalls: teams.requiredSkillInstalls,
        })
        .from(teamHosts)
        .innerJoin(teams, eq(teams.id, teamHosts.teamId))
        .where(and(eq(teamHosts.id, id), eq(teamHosts.keyDigest, keyDigest))),
    );
    if (!row) return undefined;
    return {
      policy: RemoteHostPolicySchema.parse({ ...DEFAULT_REMOTE_HOST_POLICY, ...row.policy }),
      revision: row.revision,
      requiredSkills: row.requiredSkills,
      skillInstalls: row.skillInstalls,
    };
  }

  async confirmHostPolicy(
    id: string,
    keyDigest: string,
    revision: number,
    skillsInstalled: boolean,
    localSkills: boolean,
  ): Promise<boolean> {
    if (!this.database.enabled) return false;
    const [row] = await this.database.query((db) =>
      db
        .update(teamHosts)
        .set({ appliedPolicyRevision: revision, policyConfirmedAt: sql`now()` })
        .from(teams)
        .where(
          and(
            eq(teamHosts.id, id),
            eq(teamHosts.keyDigest, keyDigest),
            eq(teams.id, teamHosts.teamId),
            eq(teams.hostPolicyRevision, revision),
            lte(sql`coalesce(${teamHosts.appliedPolicyRevision}, 0)`, revision),
            skillsInstalled ? undefined : sql`${teams.requiredSkillInstalls} = '[]'::jsonb`,
            localSkills ? undefined : sql`cardinality(${teams.requiredSkills}) = 0`,
          ),
        )
        .returning({ id: teamHosts.id }),
    );
    return !!row;
  }

  async archiveForHost(host: string, keyDigest: string): Promise<{ team: string; enabled: boolean } | undefined> {
    const [row] = await this.database.query((db) =>
      db
        .select({ team: teams.id, enabled: teams.archiveSessions })
        .from(teamHosts)
        .innerJoin(teams, eq(teams.id, teamHosts.teamId))
        .where(and(eq(teamHosts.id, host), eq(teamHosts.keyDigest, keyDigest))),
    );
    return row;
  }

  async lockArchivingHost(
    tx: CloudTransaction,
    host: string,
    teamId: string,
    keyDigest: string,
  ): Promise<string | undefined> {
    const [row] = await tx
      .select({ name: teamHosts.name })
      .from(teamHosts)
      .innerJoin(teams, eq(teams.id, teamHosts.teamId))
      .where(
        and(
          eq(teamHosts.id, host),
          eq(teamHosts.teamId, teamId),
          eq(teamHosts.keyDigest, keyDigest),
          teams.archiveSessions,
        ),
      )
      .for('share', { of: [teams, teamHosts] });
    return row?.name;
  }

  private hostsWithPolicy(db: CloudReader) {
    return db
      .select({
        id: teamHosts.id,
        teamId: teamHosts.teamId,
        name: teamHosts.name,
        revision: teams.hostPolicyRevision,
        appliedRevision: teamHosts.appliedPolicyRevision,
        confirmedAt: teamHosts.policyConfirmedAt,
      })
      .from(teamHosts)
      .innerJoin(teams, eq(teams.id, teamHosts.teamId))
      .$dynamic();
  }
}
