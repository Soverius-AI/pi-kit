import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { connect, type IncomingHttpHeaders } from 'node:http2';
import { importPKCS8, SignJWT } from 'jose';
import type { CloudLocale, RemoteNotificationDevice, RemoteNotificationTarget } from '@pi-kit/remote-protocol';
import { z } from 'zod';
import { CloudConfig, type AppleAccount, type GoogleAccount } from '../app/cloud-config';
import { PushTexts, type PushAlert } from './push-texts';

type Platform = RemoteNotificationDevice['platform'];
export type PushResult = 'sent' | 'unregistered' | 'retry' | 'failed';

const bundleId = 'ai.soverius.pikit.remote';
const googleTokenUrl = 'https://oauth2.googleapis.com/token';

@Injectable()
export class PushProviders {
  private readonly apple: AppleAccount | undefined;
  private readonly google: GoogleAccount | undefined;
  private readonly logger = new Logger(PushProviders.name);
  private appleToken?: { value: string; until: number };
  private googleToken?: { value: string; until: number };
  private pendingGoogleToken?: Promise<string>;

  constructor(@Inject(CloudConfig) config: CloudConfig) {
    this.apple = config.applePush;
    this.google = config.googlePush;
  }

  get platforms(): Record<Platform, boolean> {
    return { ios: !!this.apple, android: !!this.google };
  }

  async send(
    device: RemoteNotificationDevice,
    target: RemoteNotificationTarget,
    attentionId: string,
    locale?: CloudLocale,
  ): Promise<PushResult> {
    const alert = PushTexts.sessionAttention(locale);
    const collapse = createHash('sha256')
      .update(JSON.stringify([target.host, target.thread, attentionId]))
      .digest('hex');
    try {
      return device.platform === 'ios'
        ? await this.sendApple(device.token, target, collapse, alert)
        : await this.sendGoogle(device.token, target, collapse, alert);
    } catch (error) {
      this.logger.warn(
        `A ${device.platform} push could not be sent (${error instanceof Error ? error.name : 'unknown'}).`,
      );
      return 'retry';
    }
  }

  private async sendApple(
    token: string,
    target: RemoteNotificationTarget,
    collapse: string,
    alert: PushAlert,
  ): Promise<PushResult> {
    const account = this.apple;
    if (!account) return 'failed';
    const now = Date.now();
    if (!this.appleToken || this.appleToken.until <= now) {
      this.appleToken = {
        until: now + 40 * 60_000,
        value: await new SignJWT({})
          .setProtectedHeader({ alg: 'ES256', kid: account.keyId })
          .setIssuer(account.teamId)
          .setIssuedAt()
          .sign(await importPKCS8(account.key, 'ES256')),
      };
    }
    const server = account.environment === 'development' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
    const client = connect('https://' + server);
    return new Promise<PushResult>((resolve, reject) => {
      const timeout = setTimeout(() => client.destroy(new Error('APNs response timed out.')), 8000);
      client.once('error', reject);
      client.once('close', () => clearTimeout(timeout));
      const request = client.request({
        ':method': 'POST',
        ':path': '/3/device/' + token,
        authorization: 'bearer ' + this.appleToken?.value,
        'apns-topic': bundleId,
        'apns-push-type': 'alert',
        'apns-collapse-id': collapse,
        'apns-expiration': String(Math.floor(Date.now() / 1000) + 300),
        'content-type': 'application/json',
      });
      let status = 0;
      request.once('response', (headers: IncomingHttpHeaders) => (status = Number(headers[':status'])));
      request.once('error', (error) => {
        client.destroy();
        reject(error);
      });
      request.once('end', () => {
        client.close();
        resolve(status === 200 ? 'sent' : status === 410 ? 'unregistered' : this.failure(status));
      });
      request.resume();
      request.end(JSON.stringify({ aps: { alert, sound: 'default' }, ...target }));
    });
  }

  private async googleAccessToken(): Promise<string> {
    if (this.googleToken && this.googleToken.until > Date.now()) return this.googleToken.value;
    this.pendingGoogleToken ??= this.fetchGoogleAccessToken().finally(() => (this.pendingGoogleToken = undefined));
    return this.pendingGoogleToken;
  }

  private async fetchGoogleAccessToken(): Promise<string> {
    const account = this.google;
    if (!account) throw new Error('Firebase is unavailable.');
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(account.client_email)
      .setAudience(googleTokenUrl)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(await importPKCS8(account.private_key, 'RS256'));
    const response = await fetch(googleTokenUrl, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error('Firebase could not obtain a delivery token.');
    const result = z
      .object({ access_token: z.string(), expires_in: z.number().positive() })
      .parse(await response.json());
    this.googleToken = { value: result.access_token, until: Date.now() + (result.expires_in - 60) * 1000 };
    return this.googleToken.value;
  }

  private async sendGoogle(
    token: string,
    target: RemoteNotificationTarget,
    collapse: string,
    alert: PushAlert,
  ): Promise<PushResult> {
    if (!this.google || !target.team) return 'failed';
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${this.google.project_id}/messages:send`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + (await this.googleAccessToken()), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          data: { ...target, team: target.team },
          notification: alert,
          android: { ttl: '300s', priority: 'high', notification: { tag: collapse, channel_id: 'session-attention' } },
        },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      await response.body?.cancel();
      return 'sent';
    }
    if (response.status === 401) this.googleToken = undefined;
    const result = z
      .object({
        error: z.object({ details: z.array(z.object({ errorCode: z.string().optional() })).optional() }),
      })
      .safeParse(await response.json().catch(() => undefined));
    return result.success && result.data.error.details?.some(({ errorCode }) => errorCode === 'UNREGISTERED')
      ? 'unregistered'
      : this.failure(response.status);
  }

  private failure(status: number): PushResult {
    return status === 0 || status === 401 || status === 403 || status === 429 || status >= 500 ? 'retry' : 'failed';
  }
}
