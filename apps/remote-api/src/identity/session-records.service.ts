import { Injectable } from '@nestjs/common';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { CloudTransaction } from '../database/cloud-database';
import { browserSessions } from './browser-sessions.schema';

export type SessionRevocation = (tx: CloudTransaction, digest: string) => Promise<void>;

@Injectable()
export class SessionRecordsService {
  static readonly SESSION_LOCK = 8212054;

  private readonly revocations: SessionRevocation[] = [];

  onRevoke(revocation: SessionRevocation): void {
    this.revocations.push(revocation);
  }

  async lock(tx: CloudTransaction, digest: string): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${digest}, ${SessionRecordsService.SESSION_LOCK}))`,
    );
  }

  async live(tx: CloudTransaction, digest: string): Promise<boolean> {
    const [session] = await tx
      .select({ digest: browserSessions.tokenDigest })
      .from(browserSessions)
      .where(and(eq(browserSessions.tokenDigest, digest), gt(browserSessions.expiresAt, sql`now()`)));
    return !!session;
  }

  async revoked(tx: CloudTransaction, digest: string): Promise<void> {
    for (const revocation of this.revocations) await revocation(tx, digest);
  }
}
