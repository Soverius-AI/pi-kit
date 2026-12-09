import { RemoteSubjectSchema } from '@pi-kit/remote-protocol';
import { z } from 'zod';
import { and, eq, exists, gt, inArray, lte, sql } from 'drizzle-orm';
import type { CloudDatabase } from '../database/cloud-database';
import { browserSessions } from './browser-sessions.schema';
import { cloudAccounts } from './cloud-accounts.schema';
import type { BrowserSessionStore, MobileSessionRenewal, StoredBrowserSession } from './browser-session.store';
import type { SessionRecordsService } from './session-records.service';

const ClaimsSchema = z
  .object({
    personal: z.boolean(),
    canAccessTeams: z.boolean(),
    canCreateTeam: z.boolean(),
    mobile: z.literal(true).optional(),
    renewUntil: z.number().int().positive().optional(),
    authenticatedAt: z.number().int().positive().optional(),
    verifiedEmail: z.email().max(254).optional(),
  })
  .strict();

export class PostgresBrowserSessionStore implements BrowserSessionStore {
  constructor(
    private readonly database: CloudDatabase,
    private readonly records: SessionRecordsService,
  ) {}

  async load(now: number): Promise<StoredBrowserSession[]> {
    const rows = await this.database.query((db) =>
      db
        .select({
          digest: browserSessions.tokenDigest,
          subject: browserSessions.subject,
          claims: browserSessions.claims,
          email: cloudAccounts.email,
          expiresAt: browserSessions.expiresAt,
        })
        .from(browserSessions)
        .leftJoin(cloudAccounts, eq(cloudAccounts.subject, browserSessions.subject))
        .where(gt(browserSessions.expiresAt, new Date(now)))
        .orderBy(browserSessions.expiresAt, browserSessions.tokenDigest),
    );
    const sessions: StoredBrowserSession[] = [];
    for (const row of rows) {
      const subject = RemoteSubjectSchema.safeParse(row.subject);
      const claims = ClaimsSchema.safeParse(row.claims);
      if (!subject.success || !claims.success || subject.data !== row.subject) continue;
      const { verifiedEmail, personal, canCreateTeam } = claims.data;
      const canAccessTeams = claims.data.canAccessTeams && !!verifiedEmail && verifiedEmail === row.email;
      sessions.push({
        digest: row.digest,
        expiresAt: row.expiresAt.getTime(),
        ...(claims.data.mobile ? { mobile: true, renewUntil: claims.data.renewUntil } : {}),
        ...(claims.data.authenticatedAt ? { authenticatedAt: claims.data.authenticatedAt } : {}),
        principal: {
          subject: row.subject,
          personal,
          canAccessTeams,
          canCreateTeam: canAccessTeams && canCreateTeam,
          ...(canAccessTeams ? { verifiedEmail } : {}),
        },
      });
    }
    return sessions;
  }

  async issue(
    { digest, expiresAt, principal, mobile, renewUntil, authenticatedAt }: StoredBrowserSession,
    evicted: readonly string[],
    now: number,
  ): Promise<boolean> {
    const { subject, ...claims } = principal;
    return this.database.transaction(async (tx) => {
      if (principal.canAccessTeams) {
        const [account] = await tx
          .select({ subject: cloudAccounts.subject })
          .from(cloudAccounts)
          .where(eq(cloudAccounts.subject, subject))
          .for('share');
        if (!account) return false;
      }
      await tx.delete(browserSessions).where(lte(browserSessions.expiresAt, new Date(now)));
      if (evicted.length) await tx.delete(browserSessions).where(inArray(browserSessions.tokenDigest, [...evicted]));
      await tx.insert(browserSessions).values({
        tokenDigest: digest,
        subject,
        claims: ClaimsSchema.parse({ ...claims, mobile, renewUntil, authenticatedAt }),
        expiresAt: new Date(expiresAt),
      });
      return true;
    });
  }

  async renewMobile({ digest, subject, email, now, expiresAt }: MobileSessionRenewal): Promise<boolean> {
    return this.database.transaction(async (tx) => {
      const [session] = await tx
        .delete(browserSessions)
        .where(
          and(
            eq(browserSessions.tokenDigest, digest),
            eq(browserSessions.subject, subject),
            gt(browserSessions.expiresAt, new Date(now)),
            sql`${browserSessions.claims}->>'mobile' = 'true'`,
            exists(
              tx
                .select({ subject: cloudAccounts.subject })
                .from(cloudAccounts)
                .where(and(eq(cloudAccounts.subject, browserSessions.subject), eq(cloudAccounts.email, email))),
            ),
          ),
        )
        .returning({ claims: browserSessions.claims });
      if (!session) return false;
      await tx.insert(browserSessions).values({
        tokenDigest: digest,
        subject,
        claims: ClaimsSchema.parse(session.claims),
        expiresAt: new Date(expiresAt),
      });
      return true;
    });
  }

  async revoke(digest: string): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.records.lock(tx, digest);
      await tx.delete(browserSessions).where(eq(browserSessions.tokenDigest, digest));
      await this.records.revoked(tx, digest);
    });
  }
}
