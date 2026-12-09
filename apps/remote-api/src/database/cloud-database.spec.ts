import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teams } from '../teams/teams.schema';
import { CloudConfig } from '../app/cloud-config';
import { CloudDatabase } from './cloud-database';
import { SchemaTestDatabase } from './schema-test-database';

describe('Cloud database without a configured URL', () => {
  it('stays disabled and ready', async () => {
    const database = new CloudDatabase(new CloudConfig({}));
    await database.connect();
    expect(database.enabled).toBe(false);
    expect(await database.ready()).toBe(true);
    await expect(database.query((db) => db.select().from(teams))).rejects.toThrow('Teams are not configured.');
  });

  it.each([
    ['not-a-url', 'The team database URL is invalid.'],
    ['https://db.example.test/remote', 'The team database URL must identify a PostgreSQL host.'],
    ['postgres://db.example.test/remote?sslmode=require', /requires verified TLS/],
    ['postgres://db.example.test/remote?sslrootcert=ca.pem', /Use PI_KIT_REMOTE_DB_CA_FILE instead of sslrootcert/],
  ])('refuses the connection URL %s', (url, message) => {
    expect(() => CloudDatabase.open({ url })).toThrow(message);
  });
});

describe.skipIf(!SchemaTestDatabase.url)('Cloud database', () => {
  let fixture: SchemaTestDatabase;
  let database: CloudDatabase;

  beforeEach(async () => {
    fixture = await SchemaTestDatabase.migrated();
    vi.spyOn(CloudDatabase, 'open').mockImplementation(({ url }, options) => postgres(url, options));
    database = new CloudDatabase(fixture.settings());
  });

  afterEach(async () => {
    await database.onApplicationShutdown();
    vi.restoreAllMocks();
    await fixture.drop();
  });

  it('connects once the schema check passes', async () => {
    await database.connect();
    expect(database.enabled).toBe(true);
    expect(await database.ready()).toBe(true);
  });

  it('stays disabled when the schema check fails', async () => {
    database = new CloudDatabase(fixture.settings('https://other.example.test/realms/pi-kit'));
    await expect(database.connect()).rejects.toThrow('The team database is bound to another Keycloak issuer.');
    expect(database.enabled).toBe(false);
  });

  it('runs typed queries and keeps the PostgreSQL error of a failed one', async () => {
    await database.connect();
    const id = randomUUID();
    const hostPolicy = { sandbox: 'required' };
    await database.transaction((tx) => tx.insert(teams).values({ id, name: 'Typed', hostPolicy }));
    expect(
      await database.query((db) => db.select({ name: teams.name, hostPolicy: teams.hostPolicy }).from(teams)),
    ).toEqual([{ name: 'Typed', hostPolicy }]);
    const duplicate = { code: '23505', constraint_name: 'remote_team_pkey' };
    await expect(database.query((db) => db.insert(teams).values({ id, name: 'Again' }))).rejects.toMatchObject(
      duplicate,
    );
    await expect(database.transaction((tx) => tx.insert(teams).values({ id, name: 'Again' }))).rejects.toMatchObject(
      duplicate,
    );
  });
});
