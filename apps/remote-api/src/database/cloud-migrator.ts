import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type { Sql, TransactionSql } from 'postgres';
import type { DatabaseLogin } from '../app/cloud-config';
import { CloudDatabase } from './cloud-database';
import { CloudMigrations } from './cloud-migrations';
import { RelayLease } from './relay-lease';
import { RuntimePrivileges } from './runtime-privileges';
import { SchemaCheck } from './schema-check';

export class CloudMigrator {
  static readonly LOCK = 868390923;

  constructor(private readonly session: Sql) {}

  static async run(login: DatabaseLogin, issuer: string, runtime?: string): Promise<string[]> {
    const session = CloudDatabase.open(login, { max: 1 });
    try {
      return await new CloudMigrator(session).migrate(issuer, runtime);
    } finally {
      await session.end({ timeout: 2 });
    }
  }

  async migrate(issuer: string, runtime?: string): Promise<string[]> {
    await this.session`select pg_advisory_lock(${CloudMigrator.LOCK})`;
    const [maintenance] = await this.session<{ available: boolean }[]>`
      select pg_try_advisory_lock(${RelayLease.LOCK}) as available
    `;
    if (!maintenance?.available) throw new Error('Stop the active Cloud relay before migrating its database.');
    const before = await SchemaCheck.knownMigrations(this.session);
    await migrate(drizzle(this.session), { migrationsFolder: CloudMigrations.folder() });
    await this.session.begin(async (tx) => {
      await this.bindIssuer(tx, issuer);
      if (runtime) await this.grant(tx, runtime);
    });
    return CloudMigrations.bundled()
      .slice(before)
      .map(({ tag }) => tag);
  }

  private async bindIssuer(tx: TransactionSql, issuer: string): Promise<void> {
    await tx`insert into remote_installation (name,value) values ('issuer',${issuer}) on conflict do nothing`;
    const [identity] = await tx<{ value: string }[]>`select value from remote_installation where name='issuer'`;
    if (identity?.value !== issuer) throw new Error('The team database is bound to another Keycloak issuer.');
  }

  private async grant(tx: TransactionSql, runtime: string): Promise<void> {
    const [role] = await tx<{ safe: boolean }[]>`
      select not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb) and rolname <> current_user as safe
      from pg_roles where rolname=${runtime}
    `;
    if (!role?.safe) throw new Error('Create a separate, restricted team database runtime role before migrating.');
    const login = tx(runtime);
    await tx`grant usage on schema public, drizzle to ${login}`;
    await tx`revoke all on ${tx(RuntimePrivileges.journal)} from ${login}`;
    await tx`grant select on ${tx(RuntimePrivileges.journal)} to ${login}`;
    for (const callable of RuntimePrivileges.functions)
      await tx`grant execute on function ${tx.unsafe(callable)} to ${login}`;
    for (const { table, privileges, sequences } of RuntimePrivileges.tables()) {
      await tx`revoke all on ${tx(table)} from ${login}`;
      await tx`grant ${tx.unsafe(privileges.join(', '))} on ${tx(table)} to ${login}`;
      for (const sequence of sequences) await tx`grant usage on sequence ${tx(sequence)} to ${login}`;
    }
  }
}
