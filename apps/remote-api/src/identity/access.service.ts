import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  REMOTE_MOBILE_RENEW_WINDOW_MS,
  RemoteCapabilityTokenSchema,
  RemoteMobileTokenSchema,
  type RemoteSession,
} from '@pi-kit/remote-protocol';
import { BROWSER_SESSION_STORE, type BrowserPrincipal, type BrowserSessionStore } from './browser-session.store';
import { BearerToken } from '../app/bearer-token';
import { CloudConfig } from '../app/cloud-config';
import { Digest } from '../app/digest';

const PAIRING_TTL = 5 * 60_000;
const SESSION_TTL = 30 * 60_000;
const MOBILE_SESSION_MAX_AGE = 8 * 60 * 60_000;
const PAIRED_SESSION_LIMIT = 32;

export interface AccessSession {
  mode: 'paired' | 'browser' | 'mobile';
  expiresAt: number;
  renewUntil?: number;
  revoked: AbortController;
  oidcIdTokenHint?: string;
  authenticatedAt?: number;
  principal?: {
    subject: string;
    personal: boolean;
    canAccessTeams: boolean;
    canCreateTeam: boolean;
    verifiedEmail?: string;
  };
}

@Injectable()
export class RemoteAccessService {
  private readonly browserLimit: number;
  private pairing?: { digest: string; expiresAt: number };
  private readonly sessions = new Map<string, AccessSession>();
  private serial: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(BROWSER_SESSION_STORE) private readonly store: BrowserSessionStore,
    @Inject(CloudConfig) config: CloudConfig,
  ) {
    this.browserLimit = config.browserSessionLimit;
  }

  async hydrate(restore: (principal: BrowserPrincipal) => BrowserPrincipal | undefined = (p) => p): Promise<number> {
    return this.exclusive(async () => {
      const now = Date.now();
      let restored = 0;
      for (const stored of await this.store.load(now)) {
        if (stored.expiresAt <= now || this.sessions.has(stored.digest)) continue;
        const principal = restore(stored.principal);
        if (!principal || (stored.mobile && !principal.canAccessTeams)) continue;
        this.sessions.set(stored.digest, {
          mode: stored.mobile ? 'mobile' : 'browser',
          expiresAt: stored.expiresAt,
          renewUntil: stored.renewUntil,
          revoked: new AbortController(),
          principal,
          authenticatedAt: stored.authenticatedAt,
        });
        restored++;
      }
      return restored;
    });
  }

  offerPairing(digest: string): void {
    this.pairing = { digest, expiresAt: Date.now() + PAIRING_TTL };
  }

  clearPairing(): void {
    this.pairing = undefined;
  }

  redeem(code: string): RemoteSession | undefined {
    const now = Date.now();
    const pairing = this.pairing;
    if (!pairing || pairing.expiresAt <= now || pairing.digest !== Digest.sha256(code)) return;
    if (!this.capacity('paired', now)) return;
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + SESSION_TTL;
    this.sessions.set(Digest.sha256(token), { mode: 'paired', expiresAt, revoked: new AbortController() });
    this.clearPairing();
    return { token, expiresAt };
  }

  issueBrowserSession(
    principal: BrowserPrincipal,
    oidcIdTokenHint?: string,
    authenticatedAt?: number,
  ): Promise<RemoteSession | undefined> {
    return this.issueAccountSession(principal, 'browser', authenticatedAt, oidcIdTokenHint);
  }

  issueMobileSession(
    principal: BrowserPrincipal,
    authenticatedAt?: number,
  ): Promise<(RemoteSession & { renewUntil?: number }) | undefined> {
    return this.issueAccountSession(principal, 'mobile', authenticatedAt);
  }

  revokeAccount(subject: string): Promise<void> {
    return this.exclusive(async () => {
      for (const [key, session] of this.sessions) {
        if (session.principal?.subject === subject) this.revokeHere(key);
      }
    });
  }

  private issueAccountSession(
    principal: BrowserPrincipal,
    mode: 'browser' | 'mobile',
    authenticatedAt?: number,
    oidcIdTokenHint?: string,
  ): Promise<(RemoteSession & { renewUntil?: number }) | undefined> {
    return this.exclusive(async () => {
      const now = Date.now();
      const capacity = this.capacity('browser', now, principal);
      if (!capacity) return undefined;
      const random = randomBytes(32).toString('base64url');
      const token = mode === 'mobile' ? 'mobile_' + random : random;
      const key = Digest.sha256(token);
      const expiresAt = now + SESSION_TTL;
      const renewUntil = mode === 'mobile' ? now + MOBILE_SESSION_MAX_AGE : undefined;
      const issued = await this.store.issue(
        {
          digest: key,
          expiresAt,
          principal,
          ...(mode === 'mobile' ? { mobile: true, renewUntil } : {}),
          ...(authenticatedAt ? { authenticatedAt } : {}),
        },
        capacity.evicted,
        now,
      );
      if (!issued) return undefined;
      for (const evicted of capacity.evicted) this.revokeHere(evicted);
      this.sessions.set(key, {
        mode,
        expiresAt,
        renewUntil,
        revoked: new AbortController(),
        principal,
        oidcIdTokenHint,
        authenticatedAt,
      });
      return { token, expiresAt, ...(renewUntil ? { renewUntil } : {}) };
    });
  }

  session(authorization: string | undefined, cookie: string | undefined): AccessSession | undefined {
    if (authorization === undefined) return this.lookup(cookie, 'browser');
    const bearer = BearerToken.read(authorization);
    return RemoteMobileTokenSchema.safeParse(bearer).success
      ? this.lookup(bearer, 'mobile')
      : this.lookup(bearer, 'paired');
  }

  private lookup(token: string | undefined, mode: AccessSession['mode']): AccessSession | undefined {
    const schema = mode === 'mobile' ? RemoteMobileTokenSchema : RemoteCapabilityTokenSchema;
    if (!token || !schema.safeParse(token).success) return;
    const session = this.sessions.get(Digest.sha256(token));
    return session?.mode === mode && session.expiresAt > Date.now() ? session : undefined;
  }

  renewMobileSession(authorization: string | undefined): Promise<{ expiresAt: number } | undefined> {
    const token = BearerToken.read(authorization);
    if (!token || !RemoteMobileTokenSchema.safeParse(token).success) return Promise.resolve(undefined);
    return this.exclusive(async () => {
      const session = this.lookup(token, 'mobile');
      const principal = session?.principal;
      if (!session || !principal?.canAccessTeams || !principal.verifiedEmail) return;
      const now = Date.now();
      if (session.expiresAt - now > REMOTE_MOBILE_RENEW_WINDOW_MS || !session.renewUntil) {
        return { expiresAt: session.expiresAt };
      }
      const expiresAt = Math.min(now + SESSION_TTL, session.renewUntil);
      if (expiresAt <= session.expiresAt) return { expiresAt: session.expiresAt };
      const renewed = await this.store.renewMobile({
        digest: Digest.sha256(token),
        subject: principal.subject,
        email: principal.verifiedEmail,
        now,
        expiresAt,
      });
      if (!renewed || session.revoked.signal.aborted) return;
      session.expiresAt = expiresAt;
      return { expiresAt };
    });
  }

  revokePairedSession(authorization: string | undefined): void {
    const token = BearerToken.read(authorization);
    if (token && this.lookup(token, 'paired')) this.revokeHere(Digest.sha256(token));
  }

  async revokeMobileSession(authorization: string | undefined): Promise<void> {
    const token = BearerToken.read(authorization);
    if (!token || !RemoteMobileTokenSchema.safeParse(token).success) return;
    const key = Digest.sha256(token);
    this.revokeHere(key);
    await this.exclusive(() => this.store.revoke(key));
  }

  async revokeBrowserSession(cookie: string | undefined): Promise<string | undefined> {
    if (!cookie || !RemoteCapabilityTokenSchema.safeParse(cookie).success) return;
    const key = Digest.sha256(cookie);
    const session = this.sessions.get(key);
    if (session?.mode === 'paired') return;
    this.revokeHere(key);
    await this.exclusive(() => this.store.revoke(key));
    return session?.oidcIdTokenHint;
  }

  private capacity(
    mode: AccessSession['mode'],
    now: number,
    principal?: BrowserPrincipal,
  ): { evicted: string[] } | undefined {
    const account: string[] = [];
    let active = 0;
    for (const [key, session] of this.sessions) {
      if (session.expiresAt <= now) {
        this.revokeHere(key);
        continue;
      }
      if ((session.mode === 'paired') !== (mode === 'paired')) continue;
      active++;
      if (principal && session.principal?.subject === principal.subject) account.push(key);
    }
    const evicted = account.slice(0, Math.max(0, account.length - CloudConfig.BROWSER_SESSIONS_PER_ACCOUNT + 1));
    const limit = mode === 'paired' ? PAIRED_SESSION_LIMIT : this.browserLimit;
    return active - evicted.length >= limit ? undefined : { evicted };
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.serial.then(task, task);
    this.serial = run.catch(() => undefined);
    return run;
  }

  private revokeHere(key: string): void {
    const session = this.sessions.get(key);
    this.sessions.delete(key);
    session?.revoked.abort();
  }
}
