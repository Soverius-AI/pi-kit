import { CloudHttp, CloudProblem } from '@pi-kit/remote-cloud-http';
import { inject, Injectable } from '@angular/core';
import { CloudNativeError, CloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteMobileConnection } from './remote-access.store';
import {
  parseCloudOrigin,
  REMOTE_MOBILE_CALLBACK,
  REMOTE_MOBILE_RENEW_WINDOW_MS,
  RemoteBrowserSessionSchema,
  RemoteCapabilityTokenSchema,
  RemoteMobileRenewalSchema,
  RemoteMobileSessionSchema,
} from '@pi-kit/remote-protocol';

const sessionKey = 'pi-kit.cloud.origin';

@Injectable({ providedIn: 'root' })
export class MobileCloudSession {
  private readonly platform = inject(CloudPlatform);
  private active?: RemoteMobileConnection;
  private nextRenewal = 0;
  private storage = Promise.resolve();
  savedOrigin(): string {
    try {
      return parseCloudOrigin(localStorage.getItem(sessionKey)) ?? '';
    } catch {
      return '';
    }
  }

  async signIn(value: string, switchAccount: boolean) {
    const origin = parseCloudOrigin(value);
    if (!origin) throw new CloudProblem({ key: 'cloud.access.native.addressInvalid' });
    const check = await this.request(origin, '/session').catch(() => {
      throw new CloudProblem({ key: 'cloud.access.native.unreachable' });
    });
    const identity = RemoteBrowserSessionSchema.safeParse(check.ok ? await check.json().catch(() => undefined) : null);
    if (!identity.success) throw new CloudProblem({ key: 'cloud.access.native.notCloud' });
    if (!identity.data.signInEnabled) throw new CloudProblem({ key: 'cloud.access.native.signInDisabled' });
    const canonical = identity.data.signInOrigin && parseCloudOrigin(identity.data.signInOrigin);
    if (canonical !== origin) {
      throw new CloudProblem(
        canonical
          ? { key: 'cloud.access.native.canonical', params: { origin: canonical } }
          : { key: 'cloud.access.native.askAdministrator' },
      );
    }

    const verifier = MobileCloudSession.encode(crypto.getRandomValues(new Uint8Array(32)));
    const state = MobileCloudSession.encode(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = MobileCloudSession.encode(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
    );
    const login = new URL('/api/remote/auth/mobile/login', origin);
    login.search = new URLSearchParams({ state, challenge, ...(switchAccount ? { switch: '1' } : {}) }).toString();
    const callback = await this.platform.signIn(login.href).catch((error: unknown) => {
      throw new CloudProblem({ key: CloudNativeError.key(error, 'cloud.access.signIn.failed') });
    });
    if (!callback) return;
    const url = new URL(callback);
    if (
      url.protocol + url.pathname !== REMOTE_MOBILE_CALLBACK ||
      url.host ||
      url.hash ||
      url.searchParams.get('state') !== state
    ) {
      throw new CloudProblem({ key: 'cloud.access.signIn.unverified' });
    }

    const code = RemoteCapabilityTokenSchema.safeParse(url.searchParams.get('code'));
    if (!code.success) {
      switch (url.searchParams.get('error')) {
        case 'expired':
          throw new CloudProblem({ key: 'cloud.access.signIn.expired' });
        case 'email-required':
          throw new CloudProblem({ key: 'cloud.access.signIn.emailRequired' });
        case 'email-in-use':
          throw new CloudProblem({ key: 'cloud.access.signIn.emailInUse' });
        case 'account-deleted':
          throw new CloudProblem({ key: 'cloud.access.signIn.accountDeleted' });
        case 'unavailable':
          throw new CloudProblem({ key: 'cloud.access.signIn.temporarilyUnavailable' });
        default:
          throw new CloudProblem({ key: 'cloud.access.signIn.denied' });
      }
    }
    const response = await this.request(origin, '/mobile/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.data, verifier, state }),
    });
    const session = RemoteMobileSessionSchema.safeParse(response.ok ? await response.json() : null);
    if (!session.success) throw new CloudProblem({ key: 'cloud.access.signIn.unfinished' });
    const connection: RemoteMobileConnection = { mode: 'mobile', origin, session: session.data };
    try {
      await this.writeStorage(() => this.platform.saveSession(JSON.stringify(connection)));
    } catch (error) {
      await this.revoke(origin, session.data.token).catch(() => undefined);
      throw new CloudProblem({ key: CloudNativeError.key(error, 'cloud.access.signIn.notSaved') });
    }
    this.active = connection;
    this.nextRenewal = 0;
    this.rememberOrigin(origin);
    return connection;
  }

  async restore() {
    const value = await this.platform.loadSession().catch(async (error: unknown) => {
      if (error instanceof CloudNativeError && error.code === 'session.corrupt')
        await this.clear().catch(() => undefined);
      throw error;
    });
    if (!value) return;
    const saved = MobileCloudSession.parse(value);
    if (saved && typeof saved === 'object' && 'origin' in saved && 'session' in saved) {
      const origin = parseCloudOrigin(saved.origin);
      const session = RemoteMobileSessionSchema.safeParse(saved.session);
      if (origin && session.success && session.data.expiresAt > Date.now()) {
        const connection: RemoteMobileConnection = { mode: 'mobile', origin, session: session.data };
        this.active = connection;
        this.nextRenewal = 0;
        return connection;
      }
    }
    await this.clear();
    return undefined;
  }

  async renewIfDue(connection: RemoteMobileConnection): Promise<number | null | undefined> {
    const now = Date.now();
    const { token, expiresAt, renewUntil } = connection.session;
    if (
      this.active !== connection ||
      document.visibilityState === 'hidden' ||
      now < this.nextRenewal ||
      now >= expiresAt ||
      expiresAt - now > REMOTE_MOBILE_RENEW_WINDOW_MS ||
      !renewUntil ||
      renewUntil <= expiresAt
    )
      return;

    this.nextRenewal = now + 30_000;
    try {
      const response = await this.request(connection.origin, '/mobile/renew', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
      });
      if (this.active !== connection) return;
      if (response.status === 401) return null;
      if (!response.ok) return;
      const renewed = RemoteMobileRenewalSchema.parse(await response.json());
      if (this.active !== connection || renewed.expiresAt <= expiresAt || renewed.expiresAt > renewUntil) return;
      await this.writeStorage(() =>
        this.platform.saveSession(
          JSON.stringify({ ...connection, session: { ...connection.session, expiresAt: renewed.expiresAt } }),
        ),
      ).catch(() => undefined);
      if (this.active === connection) return renewed.expiresAt;
    } catch {
      return undefined;
    }
    return undefined;
  }

  async signOut(origin: string, token: string): Promise<boolean> {
    const revoked = this.revoke(origin, token).then(
      () => true,
      () => false,
    );
    await this.clear();
    return revoked;
  }

  clear(): Promise<void> {
    this.active = undefined;
    return this.writeStorage(() => this.platform.clearSession());
  }

  forget(): Promise<void> {
    try {
      localStorage.removeItem(sessionKey);
    } catch {
      return this.clear();
    }
    return this.clear();
  }

  async privacyUrl(origin: string): Promise<string> {
    const response = await this.request(origin, '/session');
    const identity = RemoteBrowserSessionSchema.safeParse(response.ok ? await response.json() : null);
    return identity.data?.privacyUrl ?? '';
  }

  private writeStorage(operation: () => Promise<void>): Promise<void> {
    const next = this.storage.then(operation);
    this.storage = next.catch(() => undefined);
    return next;
  }

  async retire(origin: string, token: string): Promise<void> {
    await this.revoke(origin, token).catch(() => undefined);
  }

  private async revoke(origin: string, token: string): Promise<void> {
    const response = await this.request(origin, '/mobile/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!response.ok && response.status !== 401) throw new CloudProblem({ key: 'cloud.access.signOut.failed' });
  }

  private rememberOrigin(origin: string): void {
    try {
      localStorage.setItem(sessionKey, origin);
    } catch {
      return;
    }
  }

  private static parse(value: string): unknown {
    try {
      return JSON.parse(value);
    } catch {
      return undefined;
    }
  }

  private static encode(bytes: ArrayBuffer | Uint8Array): string {
    return btoa(String.fromCharCode(...(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
  }

  private request(origin: string, path: string, options?: RequestInit): Promise<Response> {
    return fetch(origin + '/api/remote/auth' + path, {
      ...options,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: CloudHttp.signal(10_000),
    });
  }
}
