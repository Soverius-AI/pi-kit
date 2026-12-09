import { Inject, Injectable } from '@nestjs/common';
import type { RemoteTeamInvite } from '@pi-kit/remote-protocol';
import { and, desc, eq, sql } from 'drizzle-orm';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { InvitationRules } from './team-invitation-rules';
import { teamInvitations } from './team-invitations.schema';
import { teamMembers, teams } from './teams.schema';

type Delivery = RemoteTeamInvite['delivery'];
type NewInvitation = Pick<
  typeof teamInvitations.$inferInsert,
  'id' | 'teamId' | 'email' | 'role' | 'tokenDigest' | 'inviter'
>;

@Injectable()
export class TeamInvitationsRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async list(teamId: string, owner: string): Promise<RemoteTeamInvite[]> {
    const rows = await this.database.query((db) =>
      db
        .select({
          id: teamInvitations.id,
          email: teamInvitations.email,
          role: teamInvitations.role,
          state: sql<RemoteTeamInvite['state']>`case when ${teamInvitations.state}='pending'
            and ${teamInvitations.expiresAt} <= now() then 'expired' else ${teamInvitations.state} end`,
          delivery: teamInvitations.delivery,
          expiresAt: teamInvitations.expiresAt,
        })
        .from(teamInvitations)
        .innerJoin(
          teamMembers,
          and(
            eq(teamMembers.teamId, teamInvitations.teamId),
            eq(teamMembers.subject, owner),
            eq(teamMembers.role, 'owner'),
          ),
        )
        .where(eq(teamInvitations.teamId, teamId))
        .orderBy(desc(teamInvitations.updatedAt), teamInvitations.id)
        .limit(InvitationRules.LIST_LIMIT),
    );
    return rows.map(({ expiresAt, ...invitation }) => ({ ...invitation, expiresAt: expiresAt.toISOString() }));
  }

  async previous(tx: CloudTransaction, teamId: string, match: { email: string } | { id: string }) {
    const [previous] = await tx
      .select({
        id: teamInvitations.id,
        email: teamInvitations.email,
        role: teamInvitations.role,
        state: teamInvitations.state,
        expiresAt: teamInvitations.expiresAt,
      })
      .from(teamInvitations)
      .where(
        and(
          eq(teamInvitations.teamId, teamId),
          'email' in match ? eq(teamInvitations.email, match.email) : eq(teamInvitations.id, match.id),
        ),
      );
    return previous;
  }

  async save(tx: CloudTransaction, invitation: NewInvitation): Promise<string> {
    const [row] = await tx
      .insert(teamInvitations)
      .values({
        ...invitation,
        expiresAt: sql`now() + ${InvitationRules.VALID_DAYS} * interval '1 day'`,
        state: 'pending',
        delivery: 'sending',
      })
      .onConflictDoUpdate({
        target: [teamInvitations.teamId, teamInvitations.email],
        set: {
          role: sql`excluded.role`,
          tokenDigest: sql`excluded.token_digest`,
          inviter: sql`excluded.inviter`,
          expiresAt: sql`excluded.expires_at`,
          state: 'pending',
          delivery: 'sending',
          acceptedSubject: null,
          updatedAt: sql`now()`,
        },
      })
      .returning({ id: teamInvitations.id });
    return row.id;
  }

  async markDelivery(id: string, digest: string, delivery: Delivery): Promise<void> {
    await this.database.query((db) =>
      db
        .update(teamInvitations)
        .set({ delivery })
        .where(and(eq(teamInvitations.id, id), eq(teamInvitations.tokenDigest, digest))),
    );
  }

  async revokePending(tx: CloudTransaction, teamId: string, id: string): Promise<boolean> {
    const [row] = await tx
      .update(teamInvitations)
      .set({ state: 'revoked', updatedAt: sql`now()` })
      .where(and(eq(teamInvitations.teamId, teamId), eq(teamInvitations.id, id), eq(teamInvitations.state, 'pending')))
      .returning({ id: teamInvitations.id });
    return !!row;
  }

  async teamOf(tx: CloudTransaction, digest: string): Promise<string | undefined> {
    const [target] = await tx
      .select({ teamId: teamInvitations.teamId })
      .from(teamInvitations)
      .where(eq(teamInvitations.tokenDigest, digest));
    return target?.teamId;
  }

  async byToken(tx: CloudTransaction, digest: string) {
    const [invite] = await tx
      .select({
        id: teamInvitations.id,
        email: teamInvitations.email,
        role: teamInvitations.role,
        state: teamInvitations.state,
        expiresAt: teamInvitations.expiresAt,
        acceptedSubject: teamInvitations.acceptedSubject,
        teamId: teams.id,
        team: teams.name,
      })
      .from(teamInvitations)
      .innerJoin(teams, eq(teams.id, teamInvitations.teamId))
      .where(eq(teamInvitations.tokenDigest, digest));
    return invite;
  }

  async accept(tx: CloudTransaction, id: string, subject: string): Promise<void> {
    await tx
      .update(teamInvitations)
      .set({ state: 'accepted', acceptedSubject: subject, updatedAt: sql`now()` })
      .where(eq(teamInvitations.id, id));
  }
}
