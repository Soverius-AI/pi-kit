import { randomBytes, randomUUID } from 'node:crypto';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { afterAll, beforeAll, vi } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import { CloudDatabase } from './cloud-database';
import { CloudMigrator } from './cloud-migrator';

export class SchemaTestDatabase {
  static readonly url = process.env['PI_KIT_CLOUD_TEST_DATABASE_URL'];
  static readonly issuer = 'https://sso.example.test/realms/pi-kit';

  readonly runtimeRole: string;
  readonly migratorRole: string;
  private readonly name: string;
  private readonly password = randomBytes(16).toString('hex');
  private readonly server: Sql;
  private readonly connections: Sql[] = [];
  private readonly relays: CloudDatabase[] = [];
  private seeding?: Sql;

  private constructor(private readonly url: string) {
    const suffix = randomBytes(6).toString('hex');
    this.name = `pikit_schema_${suffix}`;
    this.migratorRole = `pikit_migrator_${suffix}`;
    this.runtimeRole = `pikit_runtime_${suffix}`;
    this.server = postgres(url, { max: 1, onnotice: () => undefined });
  }

  static forSuite(): SchemaTestDatabase {
    const database = new SchemaTestDatabase(SchemaTestDatabase.url ?? '');
    beforeAll(async () => {
      await database.provision();
      await database.migrate();
    });
    afterAll(() => database.drop());
    return database;
  }

  static openWithoutTls(): () => void {
    const open = vi.spyOn(CloudDatabase, 'open').mockImplementation(({ url }, options) => postgres(url, options));
    return () => open.mockRestore();
  }

  static async create(): Promise<SchemaTestDatabase> {
    const database = new SchemaTestDatabase(SchemaTestDatabase.url ?? '');
    await database.provision();
    return database;
  }

  static async migrated(): Promise<SchemaTestDatabase> {
    const database = await SchemaTestDatabase.create();
    await database.migrate();
    return database;
  }

  superuser(): Sql {
    return this.connect();
  }

  migrator(): Sql {
    return this.connect(this.migratorRole);
  }

  runtime(): Sql {
    return this.connect(this.runtimeRole);
  }

  runtimeUrl(): string {
    return this.address(this.runtimeRole);
  }

  migratorUrl(): string {
    return this.address(this.migratorRole);
  }

  async relay(): Promise<CloudDatabase> {
    const restore = SchemaTestDatabase.openWithoutTls();
    const relay = new CloudDatabase(this.settings());
    try {
      await relay.connect();
    } finally {
      restore();
    }
    this.relays.push(relay);
    return relay;
  }

  settings(issuer = SchemaTestDatabase.issuer): CloudConfig {
    return new CloudConfig({ PI_KIT_REMOTE_DATABASE_URL: this.runtimeUrl(), PI_KIT_REMOTE_OIDC_ISSUER: issuer });
  }

  async migrate(issuer = SchemaTestDatabase.issuer, runtime: string | undefined = this.runtimeRole): Promise<string[]> {
    const session = this.migrator();
    try {
      return await new CloudMigrator(session).migrate(issuer, runtime);
    } finally {
      await session.end({ timeout: 2 });
    }
  }

  async team(name = 'Team', members: Record<string, 'owner' | 'operator' | 'viewer'> = {}): Promise<string> {
    const id = randomUUID();
    await this.seed`insert into remote_team (id, name) values (${id}, ${name})`;
    for (const [subject, role] of Object.entries(members)) await this.member(id, subject, role);
    return id;
  }

  async roles(team: string): Promise<Record<string, string>> {
    const rows = await this.seed<{ subject: string; role: string }[]>`
      select subject, role from remote_team_member where team_id=${team} order by subject`;
    return Object.fromEntries(rows.map(({ subject, role }) => [subject, role]));
  }

  audit(team: string) {
    return this.seed`select actor, action, target from remote_team_audit where team_id=${team} order by id`;
  }

  async member(team: string, subject: string, role: 'owner' | 'operator' | 'viewer'): Promise<void> {
    await this.seed`insert into remote_team_member (team_id, subject, role) values (${team}, ${subject}, ${role})`;
  }

  async host(team: string, name = 'Host'): Promise<{ id: string; digest: string }> {
    const host = { id: randomUUID(), digest: randomBytes(32).toString('hex') };
    await this.seed`insert into remote_team_host (id, team_id, name, key_digest)
      values (${host.id}, ${team}, ${name}, ${host.digest})`;
    return host;
  }

  async account(subject: string, email = `${subject}@example.test`, name: string | null = null): Promise<void> {
    await this.seed`insert into remote_cloud_account (subject, email, display_name)
      values (${subject}, ${email}, ${name})`;
  }

  async whileTeamLocked<Result>(
    team: string,
    start: () => Promise<Result>,
    change: (sql: TransactionSql) => Promise<unknown>,
  ): Promise<PromiseSettledResult<Result>> {
    const outcome = await this.superuser().begin(async (tx) => {
      await tx`select id from remote_team where id=${team} for update`;
      const settled = Promise.allSettled([start()]);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await change(tx);
      return { settled };
    });
    const [result] = await outcome.settled;
    return result;
  }

  get seed(): Sql {
    this.seeding ??= this.superuser();
    return this.seeding;
  }

  async drop(): Promise<void> {
    for (const relay of this.relays) await relay.onApplicationShutdown();
    for (const connection of this.connections) await connection.end({ timeout: 2 });
    await this.server.unsafe(`drop database if exists ${this.name} with (force)`);
    await this.server.unsafe(`drop role if exists ${this.migratorRole}, ${this.runtimeRole}`);
    await this.server.end({ timeout: 2 });
  }

  private async provision(): Promise<void> {
    for (const role of [this.migratorRole, this.runtimeRole]) {
      await this.server.unsafe(`create role ${role} login password '${this.password}'`);
    }
    await this.server.unsafe(`create database ${this.name} owner ${this.migratorRole}`);
    await this.server.unsafe(`revoke connect on database ${this.name} from public`);
    await this.server.unsafe(`grant connect on database ${this.name} to ${this.migratorRole}, ${this.runtimeRole}`);
    const superuser = this.superuser();
    await superuser.unsafe(`alter schema public owner to ${this.migratorRole}`);
    await superuser.unsafe('revoke create on schema public from public');
  }

  private connect(role?: string): Sql {
    const connection = postgres(this.address(role), { max: 1, onnotice: () => undefined });
    this.connections.push(connection);
    return connection;
  }

  private address(role?: string): string {
    const url = new URL(this.url);
    url.pathname = `/${this.name}`;
    if (role) {
      url.username = role;
      url.password = this.password;
    }
    return url.toString();
  }
}
