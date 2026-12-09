import { Inject, Injectable } from '@nestjs/common';
import type { RemoteTeamRole } from '@pi-kit/remote-protocol';
import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudReader, type CloudTransaction } from '../database/cloud-database';
import type { SuccessionState } from './owner-succession';
import { TeamAuditRepository } from './team-audit.repository';
import { teamMembers, teams } from './teams.schema';

export type Membership = { teamId: string; name: string; role: RemoteTeamRole };
export type MemberRole = 'operator' | 'viewer';

@Injectable()
export class TeamRepository {
  static readonly MEMBERSHIP_LOCK = 868390924;

  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  static async lockTeams(tx: CloudTransaction, ...teamIds: string[]): Promise<boolean> {
    const ids = [...new Set(teamIds)].sort();
    const rows = await tx
      .select({ id: teams.id })
      .from(teams)
      .where(inArray(teams.id, ids))
      .orderBy(teams.id)
      .for('update');
    return rows.length === ids.length;
  }

  static async readSuccession(
    tx: CloudTransaction,
    teamId: string,
    subjects: string[],
  ): Promise<SuccessionState | undefined> {
    if (!(await TeamRepository.lockTeams(tx, teamId))) return undefined;
    const rows = await tx
      .select({ subject: teamMembers.subject, role: teamMembers.role })
      .from(teamMembers)
      .where(
        and(eq(teamMembers.teamId, teamId), or(eq(teamMembers.role, 'owner'), inArray(teamMembers.subject, subjects))),
      )
      .orderBy(teamMembers.subject)
      .for('update');
    const lastHandover = await TeamAuditRepository.lastHandover(tx, teamId);
    return { roles: new Map(rows.map(({ subject, role }) => [subject, role])), lastHandover };
  }

  static async handOver(
    tx: CloudTransaction,
    { teamId, from, to }: { teamId: string; from: string; to: string },
  ): Promise<boolean> {
    const [demoted] = await tx
      .update(teamMembers)
      .set({ role: 'operator' })
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.subject, from), eq(teamMembers.role, 'owner')))
      .returning({ subject: teamMembers.subject });
    const [promoted] = await tx
      .update(teamMembers)
      .set({ role: 'owner' })
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.subject, to), ne(teamMembers.role, 'owner')))
      .returning({ subject: teamMembers.subject });
    return !!demoted && !!promoted;
  }

  async lockMemberships(tx: CloudTransaction, subject: string): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${subject}, ${TeamRepository.MEMBERSHIP_LOCK}))`,
    );
  }

  membershipCount(tx: CloudTransaction, subject: string): Promise<number> {
    return tx.$count(teamMembers, eq(teamMembers.subject, subject));
  }

  async teams(subject: string): Promise<Membership[]> {
    return this.database.query((db) =>
      this.memberships(db)
        .where(eq(teamMembers.subject, subject))
        .orderBy(sql`lower(${teams.name})`, teams.id),
    );
  }

  async membership(teamId: string, subject: string, tx?: CloudTransaction): Promise<Membership | undefined> {
    const [row] = await this.database.query(
      (db) => this.memberships(db).where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.subject, subject))),
      tx,
    );
    return row;
  }

  async isOwner(tx: CloudTransaction, teamId: string, actor: string): Promise<boolean> {
    const [row] = await tx
      .select({ subject: teamMembers.subject })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.subject, actor), eq(teamMembers.role, 'owner')));
    return !!row;
  }

  async isMember(tx: CloudTransaction, teamId: string, subject: string): Promise<boolean> {
    const [row] = await tx
      .select({ subject: teamMembers.subject })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.subject, subject)));
    return !!row;
  }

  memberRoles(teamId: string): Promise<{ subject: string; role: RemoteTeamRole }[]> {
    return this.database.query((db) =>
      db
        .select({ subject: teamMembers.subject, role: teamMembers.role })
        .from(teamMembers)
        .where(eq(teamMembers.teamId, teamId))
        .orderBy(teamMembers.role),
    );
  }

  async insertTeam(tx: CloudTransaction, id: string, name: string): Promise<void> {
    await tx.insert(teams).values({ id, name });
  }

  async insertMember(tx: CloudTransaction, teamId: string, subject: string, role: RemoteTeamRole): Promise<void> {
    await tx.insert(teamMembers).values({ teamId, subject, role });
  }

  async changeRole(tx: CloudTransaction, teamId: string, subject: string, role: MemberRole): Promise<boolean> {
    const [member] = await tx
      .update(teamMembers)
      .set({ role })
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.subject, subject), ne(teamMembers.role, 'owner')))
      .returning({ subject: teamMembers.subject });
    return !!member;
  }

  async deleteMember(tx: CloudTransaction, teamId: string, subject: string): Promise<boolean> {
    const [removed] = await tx
      .delete(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.subject, subject), ne(teamMembers.role, 'owner')))
      .returning({ subject: teamMembers.subject });
    return !!removed;
  }

  async lockMember(tx: CloudTransaction, teamId: string, subject: string): Promise<boolean> {
    const [member] = await tx
      .select({ subject: teamMembers.subject })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.subject, subject), ne(teamMembers.role, 'owner')))
      .for('update');
    return !!member;
  }

  async saveMember(tx: CloudTransaction, teamId: string, subject: string, role: MemberRole): Promise<boolean> {
    const [row] = await tx
      .insert(teamMembers)
      .values({ teamId, subject, role })
      .onConflictDoUpdate({
        target: [teamMembers.teamId, teamMembers.subject],
        set: { role: sql`excluded.role` },
        setWhere: ne(teamMembers.role, 'owner'),
      })
      .returning({ subject: teamMembers.subject });
    return !!row;
  }

  async deleteTeam(teamId: string, actor: string, name: string): Promise<string[] | null> {
    const [result] = await this.database.query((db) =>
      db.execute<{ hosts: string[] | null }>(
        sql`select public.remote_delete_team(${teamId}, ${actor}, ${name}) as hosts`,
      ),
    );
    return result?.hosts ?? null;
  }

  private memberships(db: CloudReader) {
    return db
      .select({ teamId: teams.id, name: teams.name, role: teamMembers.role })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .$dynamic();
  }
}
