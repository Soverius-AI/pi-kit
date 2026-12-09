import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { CloudDatabase } from '../database/cloud-database';
import { accountDeletions } from './account-deletions.schema';

@Injectable()
export class AccountDeletionsRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  async awaited(subject: string): Promise<boolean> {
    const [deletion] = await this.database.query((db) =>
      db
        .select({ subject: accountDeletions.subject })
        .from(accountDeletions)
        .where(eq(accountDeletions.subject, subject)),
    );
    return !!deletion;
  }

  async oldest(limit: number): Promise<string[]> {
    const rows = await this.database.query((db) =>
      db
        .select({ subject: accountDeletions.subject })
        .from(accountDeletions)
        .orderBy(accountDeletions.requestedAt, accountDeletions.subject)
        .limit(limit),
    );
    return rows.map(({ subject }) => subject);
  }

  async finish(subject: string): Promise<void> {
    await this.database.query((db) => db.delete(accountDeletions).where(eq(accountDeletions.subject, subject)));
  }
}
