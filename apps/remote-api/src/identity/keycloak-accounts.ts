import { Inject, Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { z } from 'zod';
import { CloudConfig } from '../app/cloud-config';
import { RemoteOidcService } from './oidc.service';

type AdminAnswer = { status: number; body: unknown };

@Injectable()
export class KeycloakAccounts {
  static readonly ROLE = 'manage-users';
  private static readonly TIMEOUT_MS = 5000;
  private static readonly Manageable = z.object({ id: z.string(), access: z.object({ manage: z.literal(true) }) });
  private static readonly Refusal = z.object({ error: z.string() });

  private readonly logger = new Logger(KeycloakAccounts.name);
  private readonly users: string | undefined;
  private readonly ca: string | undefined;

  constructor(
    @Inject(RemoteOidcService) private readonly oidc: RemoteOidcService,
    @Inject(CloudConfig) config: CloudConfig,
  ) {
    const admin = config.oidc?.admin;
    this.users = admin?.users;
    this.ca = admin?.caFile ? readFileSync(admin.caFile, 'utf8') : undefined;
  }

  get configured(): boolean {
    return !!this.users;
  }

  async deletes(subject: string): Promise<boolean> {
    const answer = await this.ask('GET', subject);
    const user = KeycloakAccounts.Manageable.safeParse(answer?.body);
    if (answer && !(user.success && user.data.id === subject))
      this.logger.warn(
        `The relay's service account cannot delete sign-in accounts; it needs ${KeycloakAccounts.ROLE} (${answer.status}).`,
      );
    return user.success && user.data.id === subject;
  }

  async delete(subject: string): Promise<boolean> {
    const answer = await this.ask('DELETE', subject);
    if (!answer) return false;
    if (answer.status === 204) return true;
    if (answer.status === 404 && KeycloakAccounts.Refusal.safeParse(answer.body).success) return true;
    this.logger.warn(`The identity provider did not delete a sign-in account (${answer.status}).`);
    return false;
  }

  private async ask(method: 'GET' | 'DELETE', subject: string): Promise<AdminAnswer | undefined> {
    if (!this.users) return undefined;
    try {
      const token = await this.oidc.serviceToken();
      if (!token) throw new Error('Sign-in is not configured.');
      return await this.send(method, new URL(encodeURIComponent(subject), this.users), token);
    } catch (error) {
      this.logger.warn(
        `The identity provider's admin API was not reached (${error instanceof Error ? error.name : 'unknown'}).`,
      );
      return undefined;
    }
  }

  private send(method: 'GET' | 'DELETE', url: URL, token: string): Promise<AdminAnswer> {
    return new Promise((resolve, reject) => {
      const call = request(
        url,
        {
          method,
          ca: this.ca,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          timeout: KeycloakAccounts.TIMEOUT_MS,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            let body: unknown;
            try {
              body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
              body = undefined;
            }
            resolve({ status: response.statusCode ?? 0, body });
          });
        },
      );
      call.on('timeout', () => call.destroy(new Error('The admin API did not answer in time.')));
      call.on('error', reject);
      call.end();
    });
  }
}
