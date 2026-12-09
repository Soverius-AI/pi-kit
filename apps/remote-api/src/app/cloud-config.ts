import { CloudOrigin, DEFAULT_WORKSPACE_GIT_ORIGIN, RemoteCapabilityTokenSchema } from '@pi-kit/remote-protocol';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const GoogleAccountSchema = z.object({
  project_id: z.string().regex(/^[a-z0-9][a-z0-9-]{3,48}[a-z0-9]$/),
  client_email: z.email(),
  private_key: z.string().startsWith('-----BEGIN PRIVATE KEY-----'),
});

export type DatabaseLogin = { url: string; caFile?: string };
export type OidcSettings = NonNullable<CloudConfig['oidc']>;
export type MailSettings = NonNullable<CloudConfig['mail']>;
export type AppleAccount = NonNullable<CloudConfig['applePush']>;
export type GoogleAccount = z.infer<typeof GoogleAccountSchema>;

export class CloudConfig {
  static readonly BROWSER_SESSIONS_PER_ACCOUNT = 4;
  private static readonly DEFAULT_BROWSER_SESSION_LIMIT = 512;
  private static readonly CALLBACK_PATH = '/api/remote/auth/callback';

  private readonly settings = new Map<string, unknown>();

  private static shared?: CloudConfig;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  static fromProcess(): CloudConfig {
    CloudConfig.shared ??= new CloudConfig();
    return CloudConfig.shared;
  }

  static secret(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
    const value = env[name];
    const file = env[`${name}_FILE`];
    if (!file) return value || undefined;
    if (value) throw new Error(`Set either ${name} or ${name}_FILE.`);
    let secret: string;
    try {
      secret = readFileSync(file, 'utf8').trim();
    } catch {
      secret = '';
    }
    if (secret) return secret;
    throw new Error(`Could not read the secret configured for ${name}.`);
  }

  get teamDatabaseConfigured(): boolean {
    return !!(this.env['PI_KIT_REMOTE_DATABASE_URL'] || this.env['PI_KIT_REMOTE_DATABASE_URL_FILE']);
  }

  get database(): DatabaseLogin | undefined {
    return this.once('database', () => {
      const url = this.secret('PI_KIT_REMOTE_DATABASE_URL');
      return url ? this.login(url) : undefined;
    });
  }

  get migrationDatabase(): DatabaseLogin {
    return this.once('migrationDatabase', () => {
      const url = this.secret('PI_KIT_REMOTE_MIGRATION_DATABASE_URL');
      if (!url) throw new Error('PI_KIT_REMOTE_MIGRATION_DATABASE_URL or its _FILE setting is required.');
      return this.login(url);
    });
  }

  get issuer(): string {
    return this.required('PI_KIT_REMOTE_OIDC_ISSUER');
  }

  get runtimeDatabaseRole(): string | undefined {
    return this.env['PI_KIT_REMOTE_RUNTIME_DB_ROLE'];
  }

  get connectorKey(): string {
    return this.once('connectorKey', () => {
      const key = RemoteCapabilityTokenSchema.safeParse(this.secret('PI_KIT_REMOTE_CONNECTOR_KEY'));
      if (!key.success) throw new Error('PI_KIT_REMOTE_CONNECTOR_KEY must be a 32-byte base64url token.');
      return key.data;
    });
  }

  get port(): number {
    return this.once('port', () => {
      const port = Number(this.env['PI_KIT_REMOTE_PORT'] ?? 8443);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Invalid PI_KIT_REMOTE_PORT.');
      return port;
    });
  }

  get bind(): string {
    return this.env['PI_KIT_REMOTE_BIND'] ?? '127.0.0.1';
  }

  get tls(): { cert: Buffer; key: Buffer } {
    return this.once('tls', () => ({
      cert: readFileSync(this.required('PI_KIT_REMOTE_TLS_CERT')),
      key: readFileSync(this.required('PI_KIT_REMOTE_TLS_KEY')),
    }));
  }

  get version(): string | undefined {
    return this.env['PI_KIT_CLOUD_VERSION'] || undefined;
  }

  get trustedProxies(): string[] {
    return (this.env['PI_KIT_REMOTE_TRUSTED_PROXIES'] ?? '')
      .split(',')
      .map((proxy) => proxy.trim())
      .filter(Boolean);
  }

  get webDirectory(): string {
    return resolve(this.env['PI_KIT_REMOTE_WEB_DIR'] ?? 'dist/apps/remote-client/browser');
  }

  get workbenchDirectory(): string {
    return resolve(this.env['PI_KIT_REMOTE_WORKBENCH_DIR'] ?? 'dist/apps/renderer/browser');
  }

  get browserSessionLimit(): number {
    return this.once('browserSessionLimit', () => {
      const limit = Number(
        this.env['PI_KIT_REMOTE_BROWSER_SESSION_LIMIT'] ?? CloudConfig.DEFAULT_BROWSER_SESSION_LIMIT,
      );
      if (!Number.isInteger(limit) || limit < CloudConfig.BROWSER_SESSIONS_PER_ACCOUNT || limit > 10_000) {
        throw new Error('PI_KIT_REMOTE_BROWSER_SESSION_LIMIT must be an integer between 4 and 10000.');
      }
      return limit;
    });
  }

  get oidc() {
    return this.once('oidc', () => {
      const issuerValue = this.env['PI_KIT_REMOTE_OIDC_ISSUER'];
      if (!issuerValue) return undefined;
      const issuer = this.httpsUrl('PI_KIT_REMOTE_OIDC_ISSUER');
      const publicUrl = this.httpsUrl('PI_KIT_REMOTE_PUBLIC_URL');
      if (publicUrl.pathname !== '/') throw new Error('PI_KIT_REMOTE_PUBLIC_URL must be an origin.');
      const clientId = this.env['PI_KIT_REMOTE_OIDC_CLIENT_ID'];
      const secret = this.secret('PI_KIT_REMOTE_OIDC_CLIENT_SECRET');
      const subjects = new Set(
        (this.env['PI_KIT_REMOTE_OIDC_VIEWER_SUBJECTS'] ?? '')
          .split(',')
          .map((subject) => subject.trim())
          .filter(Boolean),
      );
      const managed = this.teamDatabaseConfigured;
      if (!clientId || !secret || (!subjects.size && !managed))
        throw new Error('OIDC requires a client ID, secret and a team database or explicit viewer subjects.');
      const realm = /\/realms\/([^/]+)\/?$/;
      const admin = this.env['PI_KIT_REMOTE_OIDC_ADMIN_URL']
        ? this.httpsUrl('PI_KIT_REMOTE_OIDC_ADMIN_URL')
        : undefined;
      const adminRealm = admin && /\/admin\/realms\/([^/]+)\/?$/.exec(admin.pathname)?.[1];
      if (admin && !(managed && adminRealm && adminRealm === realm.exec(issuer.pathname)?.[1]))
        throw new Error(
          "PI_KIT_REMOTE_OIDC_ADMIN_URL must be the admin address of the issuer's Keycloak realm, and needs a team database.",
        );
      return {
        issuer,
        accountSecurityUrl: realm.test(issuer.pathname)
          ? new URL(issuer.pathname.replace(/\/$/, '') + '/account/account-security/signing-in', issuer).href
          : undefined,
        admin: admin && {
          users: new URL(admin.pathname.replace(/\/?$/, '/users/'), admin).href,
          caFile: this.env['PI_KIT_REMOTE_OIDC_ADMIN_CA_FILE'] || undefined,
        },
        publicOrigin: publicUrl.origin,
        callback: new URL(CloudConfig.CALLBACK_PATH, publicUrl),
        clientId,
        secret,
        subjects,
        requiredGroup: this.env['PI_KIT_REMOTE_OIDC_REQUIRED_GROUP']?.trim(),
        teamCreatorGroup: this.env['PI_KIT_REMOTE_OIDC_TEAM_CREATOR_GROUP']?.trim(),
        managed,
        registrationEnabled: managed && this.env['PI_KIT_REMOTE_OIDC_REGISTRATION_ENABLED'] === '1',
      };
    });
  }

  get privacyUrl(): string | undefined {
    return this.once('privacyUrl', () =>
      this.env['PI_KIT_REMOTE_PRIVACY_URL'] ? this.httpsUrl('PI_KIT_REMOTE_PRIVACY_URL').href : undefined,
    );
  }

  get teamKeys(): { keyring: string | undefined; previous: string | undefined } {
    return this.once('teamKeys', () => ({
      keyring: this.secret('PI_KIT_REMOTE_TEAM_KEYRING'),
      previous: this.secret('PI_KIT_REMOTE_TEAM_ENCRYPTION_KEY'),
    }));
  }

  get mail() {
    return this.once('mail', () => {
      const raw = this.secret('PI_KIT_REMOTE_SMTP_URL');
      if (!raw) return undefined;
      const url = URL.parse(raw);
      if (
        !url ||
        !['smtp:', 'smtps:'].includes(url.protocol) ||
        !url.hostname ||
        (url.pathname && url.pathname !== '/') ||
        url.search ||
        url.hash
      )
        throw new Error('PI_KIT_REMOTE_SMTP_URL must be an SMTP or SMTPS URL.');
      const sender = z.email().max(254).safeParse(this.env['PI_KIT_REMOTE_MAIL_FROM']);
      if (!sender.success)
        throw new Error('PI_KIT_REMOTE_MAIL_FROM must be a sender email address when SMTP is configured.');
      return { url: url.href, from: sender.data, caFile: this.env['PI_KIT_REMOTE_SMTP_CA_FILE'] };
    });
  }

  get applePush() {
    return this.once('applePush', () => {
      const key = this.secret('PI_KIT_REMOTE_APNS_KEY');
      const keyId = this.env['PI_KIT_REMOTE_APNS_KEY_ID'];
      const teamId = this.env['PI_KIT_REMOTE_APNS_TEAM_ID'];
      if (!key && !keyId && !teamId) return undefined;
      if (!key || !keyId || !teamId || !/^[A-Z0-9]{10}$/.test(keyId) || !/^[A-Z0-9]{10}$/.test(teamId))
        throw new Error('Set PI_KIT_REMOTE_APNS_KEY, PI_KIT_REMOTE_APNS_KEY_ID and PI_KIT_REMOTE_APNS_TEAM_ID.');
      const environment = this.env['PI_KIT_REMOTE_APNS_ENVIRONMENT'] || 'production';
      if (environment !== 'production' && environment !== 'development')
        throw new Error('PI_KIT_REMOTE_APNS_ENVIRONMENT must be production or development.');
      return { key, keyId, teamId, environment } as const;
    });
  }

  get googlePush(): GoogleAccount | undefined {
    return this.once('googlePush', () => {
      const value = this.secret('PI_KIT_REMOTE_FCM_SERVICE_ACCOUNT');
      if (!value) return undefined;
      try {
        return GoogleAccountSchema.parse(JSON.parse(value));
      } catch {
        throw new Error('PI_KIT_REMOTE_FCM_SERVICE_ACCOUNT must be a Firebase service account JSON.');
      }
    });
  }

  get runnerLeaseMs(): number {
    return this.once('runnerLeaseMs', () => {
      const leaseMs = Number(this.env['PI_KIT_RUNNER_LEASE_MS'] ?? 30000);
      if (!Number.isInteger(leaseMs) || leaseMs < 3000 || leaseMs > 120000)
        throw new Error('PI_KIT_RUNNER_LEASE_MS must be between 3000 and 120000.');
      return leaseMs;
    });
  }

  get runnerGitOrigin(): string | undefined {
    return CloudOrigin.parse(this.env['PI_KIT_RUNNER_GITHUB_ORIGIN'] ?? 'https://github.com');
  }

  get runnerGitApiOrigin(): string | undefined {
    return CloudOrigin.parse(this.env['PI_KIT_RUNNER_GITHUB_API_ORIGIN'] ?? 'https://api.github.com');
  }

  get gitEnvironment(): { PATH: string | undefined; GIT_SSL_CAINFO: string | undefined } {
    return { PATH: this.env['PATH'], GIT_SSL_CAINFO: this.env['GIT_SSL_CAINFO'] };
  }

  get workspaceGitOrigin(): string | undefined {
    return CloudOrigin.parse(this.env['PI_KIT_REMOTE_WORKSPACE_GITHUB_ORIGIN'] ?? DEFAULT_WORKSPACE_GIT_ORIGIN);
  }

  runnerPublishingBindings(): string | undefined {
    return this.secret('PI_KIT_RUNNER_GITHUB_BINDINGS');
  }

  private secret(name: string): string | undefined {
    return CloudConfig.secret(name, this.env);
  }

  private login(url: string): DatabaseLogin {
    return { url, caFile: this.env['PI_KIT_REMOTE_DB_CA_FILE'] || undefined };
  }

  private required(name: string): string {
    const value = this.env[name];
    if (!value) throw new Error(`${name} is required.`);
    return value;
  }

  private httpsUrl(name: string): URL {
    const raw = this.env[name];
    const url = raw ? URL.parse(raw) : null;
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error(`${name} must be an HTTPS URL.`);
    }
    return url;
  }

  private once<Setting>(name: string, read: () => Setting): Setting {
    if (!this.settings.has(name)) this.settings.set(name, read());
    return this.settings.get(name) as Setting;
  }
}
