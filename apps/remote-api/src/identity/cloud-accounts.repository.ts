import { Inject, Injectable } from '@nestjs/common';
import type { CloudLocale } from '@pi-kit/remote-protocol';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { cloudAccounts } from './cloud-accounts.schema';

export type AccountProfile = { subject: string; email?: string; name?: string };
export type AccountRemoval = z.infer<typeof AccountRemovalSchema>;

const AccountRemovalSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('missing') }),
  z.object({ outcome: z.literal('changed') }),
  z.object({
    outcome: z.literal('deleted'),
    hosts: z.array(z.uuid()),
    teams: z.array(z.uuid()),
    left: z.array(z.uuid()),
  }),
]);

@Injectable()
export class CloudAccountsRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async save(subject: string, email: string, name: string | null): Promise<void> {
    await this.database.query((db) =>
      db
        .insert(cloudAccounts)
        .values({ subject, email, displayName: name })
        .onConflictDoUpdate({
          target: cloudAccounts.subject,
          set: { email: sql`excluded.email`, displayName: sql`excluded.display_name` },
          setWhere: sql`(${cloudAccounts.email},${cloudAccounts.displayName})
            is distinct from (excluded.email,excluded.display_name)`,
        }),
    );
  }

  async remove(subject: string, teams: readonly string[], identityPending: boolean): Promise<AccountRemoval> {
    const [row] = await this.database.query((db) =>
      db.execute<{ removal: unknown }>(
        sql`select public.remote_delete_account(${subject}, ${`{${teams.join(',')}}`}::uuid[], ${identityPending})
          as removal`,
      ),
    );
    return AccountRemovalSchema.parse(row?.removal);
  }

  async matchesVerifiedEmail(subject: string, email: string): Promise<boolean> {
    const [account] = await this.database.query((db) =>
      db
        .select({ subject: cloudAccounts.subject })
        .from(cloudAccounts)
        .where(and(eq(cloudAccounts.subject, subject), eq(cloudAccounts.email, email))),
    );
    return !!account;
  }

  async profiles(subjects: readonly string[]): Promise<AccountProfile[]> {
    if (!subjects.length) return [];
    const rows = await this.database.query((db) =>
      db
        .select({
          subject: sql<string>`listed.subject`,
          email: cloudAccounts.email,
          name: cloudAccounts.displayName,
        })
        .from(sql`jsonb_array_elements_text(${JSON.stringify(subjects)}::jsonb) as listed(subject)`)
        .leftJoin(cloudAccounts, sql`${cloudAccounts.subject} = listed.subject`)
        .orderBy(sql`coalesce(${cloudAccounts.displayName},${cloudAccounts.email},listed.subject)`),
    );
    return rows.map(({ subject, email, name }) => ({
      subject,
      ...(email ? { email } : {}),
      ...(name ? { name } : {}),
    }));
  }

  async setLocale(subject: string, locale: CloudLocale): Promise<void> {
    await this.database.query((db) =>
      db
        .update(cloudAccounts)
        .set({ locale })
        .where(and(eq(cloudAccounts.subject, subject), sql`${cloudAccounts.locale} is distinct from ${locale}`)),
    );
  }

  async locales(subjects: readonly string[], tx?: CloudTransaction): Promise<Map<string, CloudLocale>> {
    if (!subjects.length) return new Map();
    const rows = await this.database.query(
      (db) =>
        db
          .select({ subject: cloudAccounts.subject, locale: cloudAccounts.locale })
          .from(cloudAccounts)
          .where(and(inArray(cloudAccounts.subject, [...subjects]), isNotNull(cloudAccounts.locale))),
      tx,
    );
    return new Map(rows.flatMap(({ subject, locale }) => (locale ? [[subject, locale]] : [])));
  }

  async subjectForEmail(email: string, tx?: CloudTransaction): Promise<string | undefined> {
    const [account] = await this.database.query(
      (db) => db.select({ subject: cloudAccounts.subject }).from(cloudAccounts).where(eq(cloudAccounts.email, email)),
      tx,
    );
    return account?.subject;
  }

  async lockEmail(tx: CloudTransaction, subject: string, strength: 'share' | 'update'): Promise<string | undefined> {
    const [account] = await tx
      .select({ email: cloudAccounts.email })
      .from(cloudAccounts)
      .where(eq(cloudAccounts.subject, subject))
      .for(strength);
    return account?.email;
  }
}
