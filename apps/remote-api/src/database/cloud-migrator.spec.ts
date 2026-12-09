import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CloudMigrations } from './cloud-migrations';
import { RelayLease } from './relay-lease';
import { RuntimePrivileges } from './runtime-privileges';
import { SchemaTestDatabase } from './schema-test-database';

describe.skipIf(!SchemaTestDatabase.url)('Cloud migrator', () => {
  let database: SchemaTestDatabase;

  beforeEach(async () => {
    database = await SchemaTestDatabase.create();
  });

  afterEach(async () => {
    await database.drop();
  });

  it('migrates an empty database and binds the issuer', async () => {
    const tags = CloudMigrations.bundled().map(({ tag }) => tag);
    expect(await database.migrate()).toEqual(tags);
    const sql = database.superuser();
    const tables = await sql<{ name: string }[]>`
      select tablename as name from pg_tables where schemaname='public' order by tablename
    `;
    expect(tables.map(({ name }) => name)).toEqual(RuntimePrivileges.tables().map(({ table }) => table));
    expect(await sql`select name, value from remote_installation`).toEqual([
      { name: 'issuer', value: SchemaTestDatabase.issuer },
    ]);
    expect(await sql`select hash from drizzle.__drizzle_migrations order by id`).toEqual(
      CloudMigrations.bundled().map(({ hash }) => ({ hash })),
    );
  });

  it('changes nothing when it runs again', async () => {
    await database.migrate();
    const sql = database.superuser();
    const state = () => sql`
      select
        (select jsonb_agg(to_jsonb(j) order by j.id) from drizzle.__drizzle_migrations j) as journal,
        (select jsonb_agg(to_jsonb(g) order by g.table_schema, g.table_name, g.privilege_type)
          from information_schema.role_table_grants g where g.grantee=${database.runtimeRole}) as grants,
        (select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname in ('public', 'drizzle')) as relations
    `;
    const before = await state();
    expect(await database.migrate()).toEqual([]);
    expect(await state()).toEqual(before);
  });

  it('refuses to migrate while a relay serves the database', async () => {
    const relay = database.runtime();
    await relay`select pg_advisory_lock(${RelayLease.LOCK})`;
    await expect(database.migrate()).rejects.toThrow('Stop the active Cloud relay before migrating its database.');
  });

  it('refuses a database bound to another issuer', async () => {
    await database.migrate();
    await expect(database.migrate('https://other.example.test/realms/pi-kit')).rejects.toThrow(
      'The team database is bound to another Keycloak issuer.',
    );
  });

  it('refuses a database whose applied migration differs from the bundled file', async () => {
    await database.migrate();
    await database.superuser()`update drizzle.__drizzle_migrations set hash='edited' where id=1`;
    const [first] = CloudMigrations.bundled();
    await expect(database.migrate()).rejects.toThrow(`Team schema migration 1 (${first.tag}) checksum mismatch.`);
  });

  it('refuses a database migrated by a newer release', async () => {
    await database.migrate();
    await database.superuser()`
      insert into drizzle.__drizzle_migrations (hash, created_at) values ('newer', 9999999999999)
    `;
    await expect(database.migrate()).rejects.toThrow(
      `The team database has unknown schema version ${CloudMigrations.bundled().length + 1}; upgrade this service.`,
    );
  });

  it('refuses to grant the runtime privileges to the migration login', async () => {
    await expect(database.migrate(SchemaTestDatabase.issuer, database.migratorRole)).rejects.toThrow(
      'Create a separate, restricted team database runtime role before migrating.',
    );
  });

  it('lets the runtime login append to the audit and usage ledgers but never rewrite them', async () => {
    await database.migrate();
    const sql = database.runtime();
    const team = randomUUID();
    await sql`insert into remote_team (id, name) values (${team}, 'Ledger')`;
    await sql`insert into remote_team_audit (team_id, actor, action, target) values (${team}, 'a', 'b', 'c')`;
    const denied = { code: '42501' };
    await expect(sql`update remote_team_audit set actor='x' where team_id=${team}`).rejects.toMatchObject(denied);
    await expect(sql`delete from remote_team_audit where team_id=${team}`).rejects.toMatchObject(denied);
    for (const [table, column] of [
      ['remote_usage_operation', 'actor'],
      ['remote_usage_report', 'status'],
      ['remote_usage_line', 'provider'],
    ]) {
      await expect(sql`update ${sql(table)} set ${sql(column)}='x'`).rejects.toMatchObject(denied);
      await expect(sql`delete from ${sql(table)}`).rejects.toMatchObject(denied);
      await expect(sql`truncate ${sql(table)}`).rejects.toMatchObject(denied);
    }
    expect(await sql`select actor from remote_team_audit where team_id=${team}`).toEqual([{ actor: 'a' }]);
  });

  it('lets the runtime login delete a team only through remote_delete_team', async () => {
    await database.migrate();
    const sql = database.runtime();
    const team = randomUUID();
    await sql`insert into remote_team (id, name) values (${team}, 'Doomed')`;
    await sql`insert into remote_team_member (team_id, subject, role) values (${team}, 'owner-a', 'owner')`;
    await expect(sql`delete from remote_team where id=${team}`).rejects.toMatchObject({ code: '42501' });
    expect(await sql`select remote_delete_team(${team}, 'owner-a', 'Doomed') as hosts`).toEqual([{ hosts: [] }]);
    expect(await sql`select actor from remote_team_deletion where team_id=${team}`).toEqual([{ actor: 'owner-a' }]);
  });
});
