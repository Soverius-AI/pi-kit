import type { Sql, TransactionSql } from 'postgres';
import { CloudMigrations } from './cloud-migrations';
import { RuntimePrivileges } from './runtime-privileges';

type HeldPrivileges = { relation: string; held: string[]; owned: boolean };

export class SchemaCheck {
  private static readonly restricted = 'The relay must use a separate, restricted team database runtime role.';

  static async verifyRuntime(sql: Sql, issuer: string): Promise<void> {
    await sql.begin('isolation level repeatable read read only', async (tx) => {
      await SchemaCheck.assertMigrated(tx);
      await SchemaCheck.assertRestricted(tx);
      await SchemaCheck.assertGranted(tx);
      await SchemaCheck.assertCurrent(tx, issuer);
    });
  }

  static async assertCurrent(tx: Sql | TransactionSql, issuer: string): Promise<void> {
    await SchemaCheck.assertMigrated(tx);
    const applied = await SchemaCheck.knownMigrations(tx);
    const expected = CloudMigrations.bundled().length;
    if (applied !== expected) {
      throw new Error(`The team database is at schema version ${applied}, expected ${expected}; run with --migrate.`);
    }
    await SchemaCheck.assertIssuer(tx, issuer);
  }

  static async knownMigrations(sql: Sql | TransactionSql): Promise<number> {
    if (!(await SchemaCheck.migrated(sql))) return 0;
    const applied = await sql<{ hash: string }[]>`
      select hash from ${sql(RuntimePrivileges.journal)} order by created_at, id
    `;
    const bundled = CloudMigrations.bundled();
    applied.forEach(({ hash }, index) => {
      const known = bundled.at(index);
      if (!known) {
        throw new Error(`The team database has unknown schema version ${index + 1}; upgrade this service.`);
      }
      if (known.hash !== hash) {
        throw new Error(`Team schema migration ${index + 1} (${known.tag}) checksum mismatch.`);
      }
    });
    return applied.length;
  }

  private static async migrated(sql: Sql | TransactionSql): Promise<boolean> {
    const [journal] = await sql<{ present: boolean }[]>`
      select exists (
        select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where format('%s.%s', n.nspname, c.relname)=${RuntimePrivileges.journal}
      ) as present
    `;
    return !!journal?.present;
  }

  private static async assertMigrated(tx: Sql | TransactionSql): Promise<void> {
    if (!(await SchemaCheck.migrated(tx))) {
      throw new Error('The team database is not migrated; run with --migrate first.');
    }
  }

  private static async assertIssuer(tx: Sql | TransactionSql, issuer: string): Promise<void> {
    const [identity] = await tx<{ value: string }[]>`select value from remote_installation where name='issuer'`;
    if (!identity) throw new Error('The team database has no bound issuer; run with --migrate.');
    if (identity.value !== issuer) throw new Error('The team database is bound to another Keycloak issuer.');
  }

  private static async assertRestricted(tx: TransactionSql): Promise<void> {
    const [role] = await tx<{ safe: boolean }[]>`
      select not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb
        or has_database_privilege(current_database(), 'CREATE')
        or exists (
          select 1 from pg_namespace n
          where n.nspname in ('public', 'drizzle')
            and (has_schema_privilege(n.oid, 'CREATE') or pg_has_role(n.nspowner, 'USAGE'))
        )) as safe
      from pg_roles where rolname=current_user
    `;
    if (!role?.safe) throw new Error(SchemaCheck.restricted);
  }

  private static async assertGranted(tx: TransactionSql): Promise<void> {
    const [access] = await tx<{ schemas: number; callable: string[] }[]>`
      select
        (select count(*)::int from pg_namespace n
          where n.nspname in ('public', 'drizzle') and has_schema_privilege(n.oid, 'USAGE')) as schemas,
        array(select format('%s(%s)', p.proname, oidvectortypes(p.proargtypes))
          from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname='public' and has_function_privilege(p.oid, 'EXECUTE')) as callable
    `;
    if (access?.schemas !== 2) SchemaCheck.missing('usage on the team database schemas');
    const uncallable = RuntimePrivileges.functions.find((callable) => !access?.callable.includes(callable));
    if (uncallable) SchemaCheck.missing(`execute on ${uncallable}`);
    const rows = await tx<HeldPrivileges[]>`
      select case n.nspname when 'public' then c.relname else format('%s.%s', n.nspname, c.relname) end as relation,
        array(
          select lower(p) from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
          where has_table_privilege(c.oid, p)
        ) as held,
        pg_has_role(c.relowner, 'USAGE') as owned
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname in ('public', 'drizzle')
    `;
    const actual = new Map(rows.map((row) => [row.relation, row]));
    if (rows.some(({ owned }) => owned)) throw new Error(SchemaCheck.restricted);
    const expected: { table: string; privileges: readonly string[] }[] = [
      { table: RuntimePrivileges.journal, privileges: ['select'] },
      ...RuntimePrivileges.tables(),
    ];
    for (const { table, privileges } of expected) {
      const relation = actual.get(table);
      const lacking = privileges.find((privilege) => !relation?.held.includes(privilege));
      if (lacking) SchemaCheck.missing(`${lacking} on ${table}`);
      if (relation?.held.some((privilege) => !privileges.includes(privilege))) throw new Error(SchemaCheck.restricted);
    }
  }

  private static missing(privilege: string): never {
    throw new Error(`The team database runtime role is missing ${privilege}; run with --migrate.`);
  }
}
