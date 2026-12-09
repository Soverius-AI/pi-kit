import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { CloudConfig } from '../app/cloud-config';
import { NotificationDevices } from '../notifications/notification-devices.service';
import { NotificationRepository } from '../notifications/notification.repository';
import { TeamsFixture } from '../teams/teams.fixture';
import { BrowserSessionStores } from './browser-session-stores';
import type { StoredBrowserSession } from './browser-session.store';
import { PostgresBrowserSessionStore } from './postgres-browser-session.store';
import { SessionRecordsService } from './session-records.service';

class Sessions {
  static readonly now = Date.parse('2031-03-04T05:06:07.000Z');

  static digest(): string {
    return randomBytes(32).toString('hex');
  }

  static browser(subject: string, expiresAt: number, verifiedEmail?: string): StoredBrowserSession {
    return {
      digest: Sessions.digest(),
      expiresAt,
      principal: {
        subject,
        personal: false,
        canAccessTeams: !!verifiedEmail,
        canCreateTeam: !!verifiedEmail,
        ...(verifiedEmail ? { verifiedEmail } : {}),
      },
    };
  }

  static mobile(subject: string, expiresAt: number, verifiedEmail: string): StoredBrowserSession {
    return { ...Sessions.browser(subject, expiresAt, verifiedEmail), mobile: true, renewUntil: expiresAt + 1000 };
  }
}

describe.skipIf(!SchemaTestDatabase.url)('PostgreSQL browser session store', () => {
  let fixture: SchemaTestDatabase;
  let store: PostgresBrowserSessionStore;

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    const relay = await fixture.relay();
    const records = new SessionRecordsService();
    const kit = new TeamsFixture(relay);
    new NotificationDevices(
      new NotificationRepository(relay),
      relay,
      kit.vault,
      records,
      kit.accounts,
      kit.hosts,
    ).onModuleInit();
    store = new PostgresBrowserSessionStore(relay, records);
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    const sql = fixture.superuser();
    await sql`truncate remote_browser_session, remote_notification_device, remote_cloud_account cascade`;
    await sql`insert into remote_cloud_account (subject, email) values
      ('member-a', 'a@example.test'), ('member-b', 'b@example.test')`;
  });

  const rows = () =>
    fixture.superuser()`
      select token_digest as digest, subject, claims, expires_at as "expiresAt" from remote_browser_session
      order by expires_at, token_digest
    `;

  it('stores the claims without the subject and loads them back, oldest first', async () => {
    const later = Sessions.browser('member-a', Sessions.now + 20_000, 'a@example.test');
    const sooner = Sessions.mobile('member-b', Sessions.now + 10_000, 'b@example.test');
    await store.issue(later, [], Sessions.now);
    await store.issue(sooner, [], Sessions.now);
    expect(await rows()).toEqual([
      {
        digest: sooner.digest,
        subject: 'member-b',
        claims: {
          personal: false,
          canAccessTeams: true,
          canCreateTeam: true,
          verifiedEmail: 'b@example.test',
          mobile: true,
          renewUntil: sooner.renewUntil,
        },
        expiresAt: new Date(sooner.expiresAt),
      },
      {
        digest: later.digest,
        subject: 'member-a',
        claims: { personal: false, canAccessTeams: true, canCreateTeam: true, verifiedEmail: 'a@example.test' },
        expiresAt: new Date(later.expiresAt),
      },
    ]);
    expect(await store.load(Sessions.now)).toEqual([sooner, later]);
  });

  it('orders sessions with the same expiry by digest', async () => {
    const sessions = [1, 2, 3].map(() => Sessions.browser('member-a', Sessions.now + 5000, 'a@example.test'));
    for (const session of sessions) await store.issue(session, [], Sessions.now);
    expect((await store.load(Sessions.now)).map(({ digest }) => digest)).toEqual(
      sessions.map(({ digest }) => digest).sort(),
    );
  });

  it('does not load sessions that expire at or before the given time', async () => {
    const session = Sessions.browser('member-a', Sessions.now + 5000, 'a@example.test');
    await store.issue(session, [], Sessions.now);
    expect(await store.load(Sessions.now + 4999)).toHaveLength(1);
    expect(await store.load(Sessions.now + 5000)).toEqual([]);
  });

  it('withholds team access when the account email no longer matches the verified one', async () => {
    const renamed = Sessions.browser('member-a', Sessions.now + 5000, 'old@example.test');
    const unknown = Sessions.browser('member-gone', Sessions.now + 6000, 'gone@example.test');
    const personal = Sessions.browser('member-b', Sessions.now + 7000);
    await fixture.account('member-gone', 'gone@example.test');
    for (const session of [renamed, unknown, personal]) expect(await store.issue(session, [], Sessions.now)).toBe(true);
    await fixture.seed`delete from remote_cloud_account where subject='member-gone'`;
    expect((await store.load(Sessions.now)).map(({ principal }) => principal)).toEqual([
      { subject: 'member-a', personal: false, canAccessTeams: false, canCreateTeam: false },
      { subject: 'member-gone', personal: false, canAccessTeams: false, canCreateTeam: false },
      { subject: 'member-b', personal: false, canAccessTeams: false, canCreateTeam: false },
    ]);
  });

  it('issues no session for a team account that does not exist, and keeps the time of the sign-in', async () => {
    const gone = Sessions.browser('member-gone', Sessions.now + 5000, 'gone@example.test');
    expect(await store.issue(gone, [], Sessions.now)).toBe(false);
    const signedIn = { ...Sessions.mobile('member-a', Sessions.now + 6000, 'a@example.test'), authenticatedAt: 1234 };
    expect(await store.issue(signedIn, [], Sessions.now)).toBe(true);
    expect(await store.load(Sessions.now)).toEqual([signedIn]);
  });

  it('treats a row it cannot read as signed out', async () => {
    const readable = Sessions.browser('member-a', Sessions.now + 5000, 'a@example.test');
    await store.issue(readable, [], Sessions.now);
    const sql = fixture.superuser();
    await sql`insert into remote_browser_session (token_digest, subject, claims, expires_at) values
      (${Sessions.digest()}, 'member-a', ${sql.json({ personal: false, extra: true })}, ${new Date(Sessions.now + 9000)}),
      (${Sessions.digest()}, ' padded ', ${sql.json({ personal: false, canAccessTeams: false, canCreateTeam: false })},
        ${new Date(Sessions.now + 9000)})`;
    expect(await store.load(Sessions.now)).toEqual([readable]);
  });

  it('removes expired and evicted sessions when it issues a new one', async () => {
    const expired = Sessions.browser('member-a', Sessions.now - 1, 'a@example.test');
    const expiring = Sessions.browser('member-a', Sessions.now, 'a@example.test');
    const evicted = Sessions.browser('member-a', Sessions.now + 5000, 'a@example.test');
    const kept = Sessions.browser('member-b', Sessions.now + 6000, 'b@example.test');
    for (const session of [expired, expiring, evicted, kept]) await store.issue(session, [], Sessions.now - 10);
    const issued = Sessions.browser('member-a', Sessions.now + 7000, 'a@example.test');
    await store.issue(issued, [evicted.digest, Sessions.digest()], Sessions.now);
    expect((await rows()).map(({ digest }) => digest)).toEqual([kept.digest, issued.digest]);
  });

  it('keeps every session when the new one cannot be written', async () => {
    const expired = Sessions.browser('member-a', Sessions.now - 1, 'a@example.test');
    const existing = Sessions.browser('member-a', Sessions.now + 5000, 'a@example.test');
    for (const session of [expired, existing]) await store.issue(session, [], Sessions.now - 10);
    await expect(store.issue({ ...existing, expiresAt: Sessions.now + 9000 }, [], Sessions.now)).rejects.toThrow(
      /remote_browser_session_pkey/,
    );
    await expect(store.issue({ ...existing, digest: 'not-a-digest' }, [], Sessions.now)).rejects.toThrow(
      /remote_browser_session_token_digest_check/,
    );
    expect((await rows()).map(({ digest }) => digest)).toEqual([expired.digest, existing.digest]);
  });

  it('renews a live mobile session while the account keeps its email', async () => {
    const session = Sessions.mobile('member-a', Sessions.now + 5000, 'a@example.test');
    await store.issue(session, [], Sessions.now);
    const renewal = {
      digest: session.digest,
      subject: 'member-a',
      email: 'a@example.test',
      now: Sessions.now,
      expiresAt: Sessions.now + 50_000,
    };
    expect(await store.renewMobile(renewal)).toBe(true);
    expect(await store.load(Sessions.now)).toEqual([{ ...session, expiresAt: Sessions.now + 50_000 }]);
  });

  it('refuses to renew a session that is not mobile, expired, foreign or whose email changed', async () => {
    const browser = Sessions.browser('member-a', Sessions.now + 5000, 'a@example.test');
    const mobile = Sessions.mobile('member-b', Sessions.now + 5000, 'b@example.test');
    for (const session of [browser, mobile]) await store.issue(session, [], Sessions.now);
    const renewal = {
      digest: mobile.digest,
      subject: 'member-b',
      email: 'b@example.test',
      now: Sessions.now,
      expiresAt: Sessions.now + 50_000,
    };
    const before = await rows();
    expect(await store.renewMobile({ ...renewal, digest: browser.digest, subject: 'member-a' })).toBe(false);
    expect(await store.renewMobile({ ...renewal, now: Sessions.now + 5000 })).toBe(false);
    expect(await store.renewMobile({ ...renewal, subject: 'member-a' })).toBe(false);
    expect(await store.renewMobile({ ...renewal, email: 'other@example.test' })).toBe(false);
    expect(await store.renewMobile({ ...renewal, digest: Sessions.digest() })).toBe(false);
    expect(await rows()).toEqual(before);
  });

  it('revokes a session together with its notification devices and tolerates a repeat', async () => {
    const revoked = Sessions.mobile('member-a', Sessions.now + 5000, 'a@example.test');
    const kept = Sessions.mobile('member-b', Sessions.now + 6000, 'b@example.test');
    for (const session of [revoked, kept]) await store.issue(session, [], Sessions.now);
    const sql = fixture.superuser();
    await sql`insert into remote_notification_device
      (id, subject, email, session_digest, platform, sealed_token, expires_at) values
      ('device-a', 'member-a', 'a@example.test', ${revoked.digest}, 'ios', 'sealed', now() + interval '1 day'),
      ('device-b', 'member-b', 'b@example.test', ${kept.digest}, 'android', 'sealed', now() + interval '1 day')`;
    await store.revoke(revoked.digest);
    await store.revoke(revoked.digest);
    expect((await rows()).map(({ digest }) => digest)).toEqual([kept.digest]);
    expect(await sql`select id from remote_notification_device`).toEqual([{ id: 'device-b' }]);
  });

  it('keeps sessions in memory only while no team database is configured', async () => {
    const disabled = BrowserSessionStores.select(
      new CloudConfig({}),
      new CloudDatabase(new CloudConfig({})),
      new SessionRecordsService(),
    );
    const session = Sessions.mobile('member-a', Sessions.now + 5000, 'a@example.test');
    expect(await disabled.load(Sessions.now)).toEqual([]);
    await expect(disabled.issue(session, [], Sessions.now)).resolves.toBe(true);
    await expect(disabled.revoke(session.digest)).resolves.toBeUndefined();
    expect(
      await disabled.renewMobile({
        digest: session.digest,
        subject: 'member-a',
        email: 'a@example.test',
        now: Sessions.now,
        expiresAt: Sessions.now + 1,
      }),
    ).toBe(false);
  });
});
