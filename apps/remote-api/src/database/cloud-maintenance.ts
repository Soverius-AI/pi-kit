import { drizzle } from 'drizzle-orm/postgres-js';
import type { DatabaseLogin } from '../app/cloud-config';
import { CloudDatabase, type CloudTransaction } from './cloud-database';
import { cloudSchema } from './cloud-schema';
import { RelayLease } from './relay-lease';
import { SchemaCheck } from './schema-check';

export class CloudMaintenance {
  static async run<Result>(
    login: DatabaseLogin,
    issuer: string,
    relayActive: string,
    change: (tx: CloudTransaction) => Promise<Result>,
  ): Promise<Result> {
    const session = CloudDatabase.open(login, { max: 1 });
    try {
      const [maintenance] = await session<{ available: boolean }[]>`
        select pg_try_advisory_lock(${RelayLease.LOCK}) as available
      `;
      if (!maintenance?.available) throw new Error(relayActive);
      await SchemaCheck.assertCurrent(session, issuer);
      return await drizzle(session, { schema: cloudSchema }).transaction(change);
    } catch (error) {
      throw CloudDatabase.failure(error);
    } finally {
      await session.end({ timeout: 2 });
    }
  }
}
