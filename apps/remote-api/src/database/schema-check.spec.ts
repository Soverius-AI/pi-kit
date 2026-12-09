import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CloudMigrations } from './cloud-migrations';
import { SchemaCheck } from './schema-check';
import { SchemaTestDatabase } from './schema-test-database';

describe.skipIf(!SchemaTestDatabase.url)('Schema check at relay start', () => {
  const restricted = 'The relay must use a separate, restricted team database runtime role.';
  let database: SchemaTestDatabase;

  beforeEach(async () => {
    database = await SchemaTestDatabase.migrated();
  });

  afterEach(async () => {
    await database.drop();
  });

  it('accepts the runtime login after a migration', async () => {
    await expect(SchemaCheck.verifyRuntime(database.runtime(), SchemaTestDatabase.issuer)).resolves.toBeUndefined();
  });

  it('refuses a database that was never migrated', async () => {
    const empty = await SchemaTestDatabase.create();
    try {
      await expect(SchemaCheck.verifyRuntime(empty.runtime(), SchemaTestDatabase.issuer)).rejects.toThrow(
        'The team database is not migrated; run with --migrate first.',
      );
    } finally {
      await empty.drop();
    }
  });

  it('refuses a database that misses the last migration', async () => {
    await database.superuser()`
      delete from drizzle.__drizzle_migrations where id=(select max(id) from drizzle.__drizzle_migrations)
    `;
    const expected = CloudMigrations.bundled().length;
    await expect(SchemaCheck.verifyRuntime(database.runtime(), SchemaTestDatabase.issuer)).rejects.toThrow(
      `The team database is at schema version ${expected - 1}, expected ${expected}; run with --migrate.`,
    );
  });

  it('refuses a database migrated by a newer release', async () => {
    await database.superuser()`
      insert into drizzle.__drizzle_migrations (hash, created_at) values ('newer', 9999999999999)
    `;
    await expect(SchemaCheck.verifyRuntime(database.runtime(), SchemaTestDatabase.issuer)).rejects.toThrow(
      `The team database has unknown schema version ${CloudMigrations.bundled().length + 1}; upgrade this service.`,
    );
  });

  it('refuses a migration whose recorded hash differs from the bundled file', async () => {
    await database.superuser()`
      update drizzle.__drizzle_migrations set hash='edited' where id=(select max(id) from drizzle.__drizzle_migrations)
    `;
    const last = CloudMigrations.bundled().at(-1);
    await expect(SchemaCheck.verifyRuntime(database.runtime(), SchemaTestDatabase.issuer)).rejects.toThrow(
      `Team schema migration ${CloudMigrations.bundled().length} (${last?.tag}) checksum mismatch.`,
    );
  });

  it('refuses another issuer', async () => {
    await expect(
      SchemaCheck.verifyRuntime(database.runtime(), 'https://other.example.test/realms/pi-kit'),
    ).rejects.toThrow('The team database is bound to another Keycloak issuer.');
  });

  it('refuses a runtime login that may create tables', async () => {
    const sql = database.superuser();
    await sql`grant create on schema public to ${sql(database.runtimeRole)}`;
    await expect(SchemaCheck.verifyRuntime(database.runtime(), SchemaTestDatabase.issuer)).rejects.toThrow(restricted);
  });

  it('refuses a runtime login that may rewrite an append-only table', async () => {
    const sql = database.superuser();
    await sql`grant delete on remote_team_audit to ${sql(database.runtimeRole)}`;
    await expect(SchemaCheck.verifyRuntime(database.runtime(), SchemaTestDatabase.issuer)).rejects.toThrow(restricted);
  });

  it('refuses the migration login as the runtime login', async () => {
    await expect(SchemaCheck.verifyRuntime(database.migrator(), SchemaTestDatabase.issuer)).rejects.toThrow(restricted);
  });

  it('refuses a runtime login that lost a privilege it needs', async () => {
    const sql = database.superuser();
    await sql`revoke update on remote_team from ${sql(database.runtimeRole)}`;
    await expect(SchemaCheck.verifyRuntime(database.runtime(), SchemaTestDatabase.issuer)).rejects.toThrow(
      'The team database runtime role is missing update on remote_team; run with --migrate.',
    );
  });

  it('accepts the migration login for operator commands without the runtime restrictions', async () => {
    await expect(
      database.migrator().begin((tx) => SchemaCheck.assertCurrent(tx, SchemaTestDatabase.issuer)),
    ).resolves.toBeUndefined();
  });
});
