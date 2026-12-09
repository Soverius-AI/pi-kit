import type { AccessSession } from './access.service';

export type BrowserPrincipal = NonNullable<AccessSession['principal']>;

export type StoredBrowserSession = {
  digest: string;
  expiresAt: number;
  principal: BrowserPrincipal;
  mobile?: boolean;
  renewUntil?: number;
  authenticatedAt?: number;
};

export type MobileSessionRenewal = {
  digest: string;
  subject: string;
  email: string;
  now: number;
  expiresAt: number;
};

export interface BrowserSessionStore {
  load(now: number): Promise<StoredBrowserSession[]>;
  issue(session: StoredBrowserSession, evicted: readonly string[], now: number): Promise<boolean>;
  renewMobile(renewal: MobileSessionRenewal): Promise<boolean>;
  revoke(digest: string): Promise<void>;
}

export const BROWSER_SESSION_STORE = Symbol('BrowserSessionStore');

export class VolatileBrowserSessionStore implements BrowserSessionStore {
  async load(): Promise<StoredBrowserSession[]> {
    return [];
  }

  async issue(): Promise<boolean> {
    return true;
  }

  async renewMobile(): Promise<boolean> {
    return false;
  }

  async revoke(): Promise<void> {
    return undefined;
  }
}
