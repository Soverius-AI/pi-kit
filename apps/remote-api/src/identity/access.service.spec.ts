import 'reflect-metadata';
import { afterEach, expect, it, vi } from 'vitest';
import { RemoteAccessService } from './access.service';
import { CloudConfig } from '../app/cloud-config';
import {
  VolatileBrowserSessionStore,
  type BrowserSessionStore,
  type StoredBrowserSession,
} from './browser-session.store';
import { Digest } from '../app/digest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function durableStore() {
  const rows = new Map<string, StoredBrowserSession>();
  const store: BrowserSessionStore & { rows: typeof rows; failing: boolean; accountless: boolean } = {
    rows,
    failing: false,
    accountless: false,
    async load(now) {
      if (store.failing) throw new Error('database unavailable');
      return [...rows.values()].filter(({ expiresAt }) => expiresAt > now).sort((a, b) => a.expiresAt - b.expiresAt);
    },
    async issue(session, evicted, now) {
      if (store.failing) throw new Error('database unavailable');
      for (const [key, row] of rows) if (row.expiresAt <= now || evicted.includes(key)) rows.delete(key);
      if (store.accountless) return false;
      rows.set(session.digest, structuredClone(session));
      return true;
    },
    async renewMobile({ digest, subject, email, now, expiresAt }) {
      if (store.failing) throw new Error('database unavailable');
      const session = rows.get(digest);
      if (
        !session?.mobile ||
        session.expiresAt <= now ||
        session.principal.subject !== subject ||
        session.principal.verifiedEmail !== email
      )
        return false;
      rows.set(digest, { ...session, expiresAt });
      return true;
    },
    async revoke(key) {
      if (store.failing) throw new Error('database unavailable');
      rows.delete(key);
    },
  };
  return store;
}

const firstUser = { subject: 'first', personal: false, canAccessTeams: true, canCreateTeam: false };

it('bounds sessions per account and keeps personal pairing capacity independent', async () => {
  const access = new RemoteAccessService(
    new VolatileBrowserSessionStore(),
    new CloudConfig({ PI_KIT_REMOTE_BROWSER_SESSION_LIMIT: '5' }),
  );
  const otherUser = { ...firstUser, subject: 'other' };
  const oldest = await access.issueBrowserSession(firstUser);
  const old = access.session(undefined, oldest?.token);
  expect(old).toBeDefined();
  const second = await access.issueBrowserSession(otherUser);
  expect(second).toBeDefined();
  for (let index = 0; index < 5; index++) expect(await access.issueBrowserSession(firstUser)).toBeDefined();

  expect(old?.revoked.signal.aborted).toBe(true);
  expect(access.session(undefined, oldest?.token)).toBeUndefined();
  expect(access.session(undefined, second?.token)?.principal?.subject).toBe('other');

  const code = 'x'.repeat(43);
  access.offerPairing(Digest.sha256(code));
  const paired = access.redeem(code);
  expect(paired).toBeDefined();
  expect(access.session(`Bearer ${paired?.token}`, undefined)?.mode).toBe('paired');
  expect(access.redeem(code)).toBeUndefined();
});

it('keeps the account limit under concurrent sign-ins', async () => {
  const store = durableStore();
  const access = new RemoteAccessService(store, new CloudConfig({}));
  await Promise.all(Array.from({ length: 9 }, () => access.issueBrowserSession(firstUser)));
  expect(store.rows.size).toBe(4);
});

it('restores browser sessions after a restart with their original expiry, but not paired sessions', async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-04T10:00:00Z') });
  const store = durableStore();
  const before = new RemoteAccessService(store, new CloudConfig({}));
  const browser = await before.issueBrowserSession({ ...firstUser, verifiedEmail: 'first@example.invalid' });
  const code = 'y'.repeat(43);
  before.offerPairing(Digest.sha256(code));
  const paired = before.redeem(code);
  expect([...store.rows.keys()]).toEqual([Digest.sha256(browser!.token)]);
  expect(JSON.stringify([...store.rows.values()])).not.toContain(browser!.token);

  vi.advanceTimersByTime(10 * 60_000);
  const after = new RemoteAccessService(store, new CloudConfig({}));
  expect(await after.hydrate()).toBe(1);
  const restored = after.session(undefined, browser!.token);
  expect(restored?.expiresAt).toBe(browser!.expiresAt);
  expect(restored?.principal).toEqual({ ...firstUser, verifiedEmail: 'first@example.invalid' });
  expect(after.session(`Bearer ${paired!.token}`, undefined)).toBeUndefined();
  expect(after.session(`Bearer ${browser!.token}`, undefined)).toBeUndefined();

  vi.advanceTimersByTime(20 * 60_000);
  expect(after.session(undefined, browser!.token)).toBeUndefined();
  expect(await new RemoteAccessService(store, new CloudConfig({})).hydrate()).toBe(0);
});

it('restores a mobile credential only as a bearer and revokes it durably', async () => {
  const store = durableStore();
  const issued = await new RemoteAccessService(store, new CloudConfig({})).issueMobileSession(firstUser);
  expect(issued).toBeDefined();
  const token = issued!.token;
  expect(store.rows.get(Digest.sha256(token))?.mobile).toBe(true);
  expect(JSON.stringify([...store.rows.values()])).not.toContain(token);

  const downgraded = new RemoteAccessService(store, new CloudConfig({}));
  expect(await downgraded.hydrate((principal) => ({ ...principal, canAccessTeams: false }))).toBe(0);
  const restored = new RemoteAccessService(store, new CloudConfig({}));
  expect(await restored.hydrate()).toBe(1);
  expect(restored.session(undefined, token)).toBeUndefined();
  const authorization = 'Bearer ' + token;
  const live = restored.session(authorization, undefined);
  expect(live?.mode).toBe('mobile');
  expect(live?.expiresAt).toBe(issued!.expiresAt);

  await restored.revokeMobileSession(authorization);
  expect(live?.revoked.signal.aborted).toBe(true);
  expect(await new RemoteAccessService(store, new CloudConfig({})).hydrate()).toBe(0);
});

it('renews an active mobile session durably and stops at the workday limit', async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-07T08:00:00Z') });
  const store = durableStore();
  const access = new RemoteAccessService(store, new CloudConfig({}));
  const principal = { ...firstUser, verifiedEmail: 'first@example.invalid' };
  const issued = (await access.issueMobileSession(principal))!;
  const browser = (await access.issueBrowserSession(principal))!;
  const pairedCode = 'p'.repeat(43);
  access.offerPairing(Digest.sha256(pairedCode));
  const paired = access.redeem(pairedCode)!;
  const authorization = 'Bearer ' + issued.token;

  expect(await access.renewMobileSession('Bearer ' + browser.token)).toBeUndefined();
  expect(await access.renewMobileSession('Bearer ' + paired.token)).toBeUndefined();
  expect(await access.renewMobileSession(authorization)).toEqual({ expiresAt: issued.expiresAt });

  vi.advanceTimersByTime(26 * 60_000);
  const renewed = await access.renewMobileSession(authorization);
  expect(renewed?.expiresAt).toBe(Date.now() + 30 * 60_000);
  const restarted = new RemoteAccessService(store, new CloudConfig({}));
  await restarted.hydrate();
  expect(restarted.session(authorization, undefined)?.expiresAt).toBe(renewed?.expiresAt);
  expect(restarted.session(authorization, undefined)?.renewUntil).toBe(issued.renewUntil);

  for (let count = 0; count < 17; count++) {
    vi.advanceTimersByTime(26 * 60_000);
    await restarted.renewMobileSession(authorization);
  }
  expect(restarted.session(authorization, undefined)?.expiresAt).toBe(issued.renewUntil);
  vi.setSystemTime(issued.renewUntil!);
  expect(await restarted.renewMobileSession(authorization)).toBeUndefined();
});

it('rejects mobile renewal when the stored email binding changes', async () => {
  vi.useFakeTimers();
  const store = durableStore();
  const access = new RemoteAccessService(store, new CloudConfig({}));
  const issued = (await access.issueMobileSession({ ...firstUser, verifiedEmail: 'first@example.invalid' }))!;
  const row = store.rows.get(Digest.sha256(issued.token))!;
  row.principal.verifiedEmail = 'different@example.invalid';
  vi.advanceTimersByTime(26 * 60_000);
  expect(await access.renewMobileSession('Bearer ' + issued.token)).toBeUndefined();
  expect(row.expiresAt).toBe(issued.expiresAt);
});

it('lets the current sign-in settings narrow or drop a restored session', async () => {
  const store = durableStore();
  const before = new RemoteAccessService(store, new CloudConfig({}));
  const personal = await before.issueBrowserSession({ ...firstUser, subject: 'personal', personal: true });
  const team = await before.issueBrowserSession(firstUser);
  const after = new RemoteAccessService(store, new CloudConfig({}));
  expect(await after.hydrate((principal) => (principal.personal ? undefined : principal))).toBe(1);
  expect(after.session(undefined, personal!.token)).toBeUndefined();
  expect(after.session(undefined, team!.token)?.principal?.subject).toBe('first');
});

it('keeps sign-out and replacement after a restart', async () => {
  const store = durableStore();
  const before = new RemoteAccessService(store, new CloudConfig({}));
  const signedOut = await before.issueBrowserSession(firstUser, 'test-id-token-hint');
  const replaced = await before.issueBrowserSession({ ...firstUser, subject: 'second' });
  const live = before.session(undefined, signedOut!.token);
  expect([...store.rows.values()].some((row) => 'oidcIdTokenHint' in row)).toBe(false);
  await expect(before.revokeBrowserSession(signedOut!.token)).resolves.toBe('test-id-token-hint');
  expect(live?.revoked.signal.aborted).toBe(true);
  await before.revokeBrowserSession(replaced!.token);
  const replacement = await before.issueBrowserSession({ ...firstUser, subject: 'second' });

  const after = new RemoteAccessService(store, new CloudConfig({}));
  await after.hydrate();
  expect(after.session(undefined, signedOut!.token)).toBeUndefined();
  expect(after.session(undefined, replaced!.token)).toBeUndefined();
  expect(after.session(undefined, replacement!.token)?.principal?.subject).toBe('second');
});

it('fails closed when the session store is unavailable', async () => {
  const store = durableStore();
  const access = new RemoteAccessService(store, new CloudConfig({}));
  const session = await access.issueBrowserSession(firstUser);
  const live = access.session(undefined, session!.token);

  store.failing = true;
  await expect(access.issueBrowserSession(firstUser)).rejects.toThrow();
  expect(store.rows.size).toBe(1);
  await expect(access.revokeBrowserSession(session!.token)).rejects.toThrow();
  expect(live?.revoked.signal.aborted).toBe(true);
  expect(access.session(undefined, session!.token)).toBeUndefined();
  await expect(new RemoteAccessService(store, new CloudConfig({})).hydrate()).rejects.toThrow();

  store.failing = false;
  await access.revokeBrowserSession(session!.token);
  expect(store.rows.size).toBe(0);
});

it('keeps the time of the sign-in on a session across a restart', async () => {
  const store = durableStore();
  const signedInAt = Date.now() - 60_000;
  const access = new RemoteAccessService(store, new CloudConfig({}));
  const browser = await access.issueBrowserSession(firstUser, undefined, signedInAt);
  const mobile = await access.issueMobileSession(firstUser, signedInAt);
  const silent = await access.issueBrowserSession(firstUser);
  expect(access.session(undefined, browser?.token)?.authenticatedAt).toBe(signedInAt);
  expect(access.session(`Bearer ${mobile?.token}`, undefined)?.authenticatedAt).toBe(signedInAt);
  expect(access.session(undefined, silent?.token)?.authenticatedAt).toBeUndefined();
  const restarted = new RemoteAccessService(store, new CloudConfig({}));
  await restarted.hydrate();
  expect(restarted.session(undefined, browser?.token)?.authenticatedAt).toBe(signedInAt);
  expect(restarted.session(undefined, silent?.token)?.authenticatedAt).toBeUndefined();
});

it('ends every session of a deleted account at once and issues none for an account that is gone', async () => {
  const store = durableStore();
  const access = new RemoteAccessService(store, new CloudConfig({}));
  const browser = await access.issueBrowserSession(firstUser);
  const mobile = await access.issueMobileSession(firstUser);
  const other = await access.issueBrowserSession({ ...firstUser, subject: 'other' });
  const live = access.session(undefined, browser?.token);
  await access.revokeAccount(firstUser.subject);
  expect(live?.revoked.signal.aborted).toBe(true);
  expect(access.session(undefined, browser?.token)).toBeUndefined();
  expect(access.session(`Bearer ${mobile?.token}`, undefined)).toBeUndefined();
  expect(access.session(undefined, other?.token)?.principal?.subject).toBe('other');
  store.accountless = true;
  expect(await access.issueBrowserSession(firstUser)).toBeUndefined();
  expect(await access.issueMobileSession(firstUser)).toBeUndefined();
});
