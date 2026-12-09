import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { readFileSync } from 'node:fs';
import postgres, { type Sql } from 'postgres';
import { CloudConfig, type DatabaseLogin } from '../app/cloud-config';
import { cloudSchema } from './cloud-schema';
import { SchemaCheck } from './schema-check';

export type CloudQueries = PostgresJsDatabase<typeof cloudSchema>;
export type CloudTransaction = Parameters<Parameters<CloudQueries['transaction']>[0]>[0];
export type CloudReader = CloudQueries | CloudTransaction;

@Injectable()
export class CloudDatabase implements OnApplicationShutdown {
  private connection?: Sql;
  private queries?: CloudQueries;
  private readinessProbe?: Promise<boolean>;

  constructor(@Inject(CloudConfig) private readonly config: CloudConfig) {}

  static open(
    login: DatabaseLogin,
    options: {
      max?: number;
      idle_timeout?: number;
      max_lifetime?: null;
      onclose?: () => void;
      connection?: { application_name?: string };
    } = {},
  ): Sql {
    let url: URL;
    try {
      url = new URL(login.url);
    } catch {
      throw new Error('The team database URL is invalid.');
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.searchParams.has('host')) {
      throw new Error('The team database URL must identify a PostgreSQL host.');
    }
    for (const key of ['sslmode', 'ssl']) {
      const mode = url.searchParams.get(key);
      if (mode !== null && mode !== 'verify-full') {
        throw new Error('The team database requires verified TLS; remove sslmode or use sslmode=verify-full.');
      }
      url.searchParams.delete(key);
    }
    for (const key of ['sslrootcert', 'sslcert', 'sslkey']) {
      if (url.searchParams.has(key)) throw new Error(`Use PI_KIT_REMOTE_DB_CA_FILE instead of ${key} in the URL.`);
    }
    const ssl = login.caFile
      ? { rejectUnauthorized: true, ca: readFileSync(login.caFile, 'utf8') }
      : { rejectUnauthorized: true };
    return postgres(url.toString(), { connect_timeout: 7, ...options, ssl });
  }

  get enabled(): boolean {
    return !!this.connection;
  }

  async query<Result>(
    run: (db: CloudQueries | CloudTransaction) => PromiseLike<Result>,
    tx?: CloudTransaction,
  ): Promise<Result> {
    if (tx) return run(tx);
    try {
      return await run(this.db);
    } catch (error) {
      throw CloudDatabase.failure(error);
    }
  }

  async transaction<Result>(
    run: (tx: CloudTransaction) => Promise<Result>,
    config?: PgTransactionConfig,
  ): Promise<Result> {
    try {
      return await this.db.transaction(run, config);
    } catch (error) {
      throw CloudDatabase.failure(error);
    }
  }

  static failure(error: unknown): unknown {
    return error instanceof DrizzleQueryError && error.cause ? error.cause : error;
  }

  private get db(): CloudQueries {
    if (!this.queries) throw new Error('Teams are not configured.');
    return this.queries;
  }

  async connect(): Promise<void> {
    const login = this.config.database;
    if (!login || this.connection) return;
    const issuer = this.config.issuer;
    const connection = CloudDatabase.open(login, { max: 10 });
    try {
      await SchemaCheck.verifyRuntime(connection, issuer);
    } catch (error) {
      await connection.end({ timeout: 1 });
      throw error;
    }
    this.connection = connection;
    this.queries = drizzle(connection, { schema: cloudSchema });
  }

  async ready(): Promise<boolean> {
    if (!this.connection) return true;
    this.readinessProbe ??= this.connection`select 1`
      .then(
        () => true,
        () => false,
      )
      .finally(() => {
        this.readinessProbe = undefined;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<boolean>((resolve) => {
      timer = setTimeout(resolve, 1000, false).unref();
    });
    try {
      return await Promise.race([this.readinessProbe, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.connection?.end({ timeout: 2 });
  }
}
