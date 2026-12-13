import { CloudConfig } from '../app/cloud-config';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudDatabase } from '../database/cloud-database';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { SessionRecordsService } from '../identity/session-records.service';
import { TeamsFixture } from '../teams/teams.fixture';
import { NotificationDevices } from './notification-devices.service';
import { NotificationRepository, type NotificationDelivery } from './notification.repository';
import { Digest } from '../app/digest';
import type { RemoteAccessService } from '../identity/access.service';
import type { RemoteOidcService } from '../identity/oidc.service';
import { NotificationsService } from './notifications.service';
import type { PushProviders } from './push-providers';

describe.skipIf(!SchemaTestDatabase.url)('Notification repository', () => {
  let fixture: SchemaTestDatabase;
  let devices: NotificationDevices;
  const build = (database: CloudDatabase) => {
    const kit = new TeamsFixture(database);
    return new NotificationDevices(
      new NotificationRepository(database),
      database,
      kit.vault,
      new SessionRecordsService(),
      kit.accounts,
      kit.hosts,
    );
  };
  let team: string;
  let host: string;

  const session = () => randomBytes(32).toString('hex');
  const signIn = async (subject: string, expires = "now() + interval '1 hour'") => {
    const token = session();
    await fixture.seed.unsafe(
      `insert into remote_browser_session (token_digest, subject, claims, expires_at)
       values ('${token}', '${subject}', '{}', ${expires})`,
    );
    return token;
  };
  const stored = () =>
    fixture.seed`select id, subject, email, session_digest as session, platform from remote_notification_device
      order by subject, id`;
  const deliveries = () =>
    fixture.seed`select device_id as device, thread_id as thread, attention_id as attention, attempts, finished,
      round(extract(epoch from retry_at - now()))::int as "retryIn"
      from remote_notification_delivery order by device_id, thread_id`;
  const wait = (thread = 'thread-1', attention = 'attention-1') => ({ host, thread, attention });

  beforeAll(async () => {
    fixture = await SchemaTestDatabase.migrated();
    const relay = await fixture.relay();
    vi.stubEnv('PI_KIT_REMOTE_TEAM_KEYRING', '');
    vi.stubEnv('PI_KIT_REMOTE_TEAM_ENCRYPTION_KEY', randomBytes(32).toString('base64url'));
    devices = build(relay);
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  beforeEach(async () => {
    await fixture.seed`truncate remote_team, remote_cloud_account, remote_browser_session cascade`;
    for (const subject of ['owner-a', 'operator-b', 'viewer-c']) await fixture.account(subject);
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator', 'viewer-c': 'viewer' });
    host = (await fixture.host(team)).id;
  });

  it('enrolls a device for a live mobile session and seals its token', async () => {
    const token = await signIn('owner-a');
    expect(await devices.register(token, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-1' })).toBe(
      true,
    );
    const id = Digest.sha256('ios:apns-1');
    expect(await stored()).toEqual([
      { id, subject: 'owner-a', email: 'owner-a@example.test', session: token, platform: 'ios' },
    ]);
    const [row] = await fixture.seed<{ sealed: string; days: number }[]>`
      select sealed_token as sealed, round(extract(epoch from expires_at - now()) / 86400)::int as days
      from remote_notification_device`;
    expect(row.days).toBe(30);
    expect(row.sealed).not.toContain('apns-1');
    expect(devices.token({ subject: 'owner-a', device: id, sealed: row.sealed } as NotificationDelivery)).toBe(
      'apns-1',
    );
    expect(devices.enabled).toBe(true);
  });

  it('enrolls nothing without a live session', async () => {
    const expired = await signIn('owner-a', "now() - interval '1 second'");
    const device = { platform: 'android', token: 'fcm-1' } as const;
    expect(await devices.register(expired, 'owner-a', 'owner-a@example.test', device)).toBe(false);
    expect(await devices.register(session(), 'owner-a', 'owner-a@example.test', device)).toBe(false);
    expect(await stored()).toEqual([]);
  });

  it('keeps one device per session and moves a device that signs in again', async () => {
    const first = await signIn('owner-a');
    await devices.register(first, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-1' });
    await devices.register(first, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-2' });
    expect((await stored()).map(({ id }) => id)).toEqual([Digest.sha256('ios:apns-2')]);
    const second = await signIn('operator-b');
    await devices.register(second, 'operator-b', 'operator-b@example.test', { platform: 'ios', token: 'apns-2' });
    expect(await stored()).toEqual([
      {
        id: Digest.sha256('ios:apns-2'),
        subject: 'operator-b',
        email: 'operator-b@example.test',
        session: second,
        platform: 'ios',
      },
    ]);
  });

  it('keeps every signed-in installation eligible when the same account adds more phones', async () => {
    const tokens = Array.from({ length: 11 }, (_, i) => 'apns-' + i);
    for (const token of tokens)
      await devices.register(await signIn('owner-a'), 'owner-a', 'owner-a@example.test', { platform: 'ios', token });
    const due = await devices.due([wait()], ['ios']);
    expect(due.map((delivery) => devices.token(delivery)).sort()).toEqual(tokens.sort());
  });

  it('rejects a device for an account that does not exist', async () => {
    const token = await signIn('stranger');
    await expect(
      devices.register(token, 'stranger', 'stranger@example.test', { platform: 'ios', token: 'apns-x' }),
    ).rejects.toThrow(/remote_notification_device_subject_fkey/);
  });

  it('removes the devices of a session and the expired ones', async () => {
    const first = await signIn('owner-a');
    const second = await signIn('operator-b');
    await devices.register(first, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-1' });
    await devices.register(second, 'operator-b', 'operator-b@example.test', { platform: 'ios', token: 'apns-2' });
    await devices.remove(first);
    await devices.remove(first);
    expect((await stored()).map(({ subject }) => subject)).toEqual(['operator-b']);
    await devices.removeExpired();
    expect(await stored()).toHaveLength(1);
    await fixture.seed`update remote_notification_device set expires_at = now()`;
    await devices.removeExpired();
    expect(await stored()).toEqual([]);
  });

  const origin = 'https://cloud.example.test';
  const relay = () => {
    const send = vi.fn<PushProviders['send']>().mockResolvedValue('sent');
    const service = new NotificationsService(
      devices,
      { platforms: { ios: true, android: true }, send } as unknown as PushProviders,
      { publicOrigin: origin } as RemoteOidcService,
      {} as RemoteAccessService,
    );
    return { send, service };
  };

  it('pushes each new Inbox approval once per mobile device with a route and no question text', async () => {
    const { send, service } = relay();
    for (const [subject, platform] of [
      ['owner-a', 'ios'],
      ['operator-b', 'android'],
    ] as const)
      await devices.register(await signIn(subject), subject, subject + '@example.test', {
        platform,
        token: platform + '-token',
      });
    const thread = 'acp-thread';
    const observe = (id: string) =>
      service.observe(host, {
        state: 'online',
        canControl: true,
        threads: [{ id: thread, title: 'Private work', activity: 'waiting', attentionId: Digest.sha256(id) }],
      });
    const sentToBoth = (id: string) =>
      vi.waitFor(async () => {
        const delivery = { attention: Digest.sha256(id), finished: true };
        expect(await deliveries()).toMatchObject([delivery, delivery]);
      });
    service.onModuleInit();
    try {
      observe('ask');
      observe('ask');
      await sentToBoth('ask');
      service.observe(host, { state: 'offline' });
      observe('ask');
      observe('ask again');
      await sentToBoth('ask again');
      expect(send).toHaveBeenCalledTimes(4);
      for (const platform of ['ios', 'android']) {
        for (const id of ['ask', 'ask again'])
          expect(send).toHaveBeenCalledWith(
            { platform, token: platform + '-token' },
            { type: 'pi-kit.session-attention', origin, team, host, thread },
            Digest.sha256(id),
            undefined,
          );
      }
    } finally {
      await service.onModuleDestroy();
    }
  });

  it('hands each delivery the language its account chose', async () => {
    const owner = await signIn('owner-a');
    const operator = await signIn('operator-b');
    await devices.register(owner, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-a' });
    await devices.register(operator, 'operator-b', 'operator-b@example.test', { platform: 'android', token: 'fcm-b' });
    await fixture.seed`update remote_cloud_account set locale='de' where subject='operator-b'`;
    const due = await devices.due([wait()], ['ios', 'android']);
    expect(Object.fromEntries(due.map(({ subject, locale }) => [subject, locale]))).toEqual({
      'owner-a': undefined,
      'operator-b': 'de',
    });
  });

  it('finds the devices of owners and operators that still wait for an attention', async () => {
    const owner = await signIn('owner-a');
    const operator = await signIn('operator-b');
    const viewer = await signIn('viewer-c');
    await devices.register(owner, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-a' });
    await devices.register(operator, 'operator-b', 'operator-b@example.test', { platform: 'android', token: 'fcm-b' });
    await devices.register(viewer, 'viewer-c', 'viewer-c@example.test', { platform: 'ios', token: 'apns-c' });
    const due = await devices.due([wait()], ['ios', 'android']);
    const sealed = await fixture.seed<{ id: string; sealed: string }[]>`
      select id, sealed_token as sealed from remote_notification_device`;
    const expected = (subject: string, platform: string, token: string, signedIn: string) => ({
      host,
      thread: 'thread-1',
      attention: 'attention-1',
      team,
      device: Digest.sha256(`${platform}:${token}`),
      session: signedIn,
      subject,
      platform,
      sealed: sealed.find(({ id }) => id === Digest.sha256(`${platform}:${token}`))?.sealed,
      attempts: 0,
    });
    expect([...due].sort((left, right) => left.subject.localeCompare(right.subject))).toEqual([
      expected('operator-b', 'android', 'fcm-b', operator),
      expected('owner-a', 'ios', 'apns-a', owner),
    ]);
    expect((await devices.due([wait()], ['android'])).map(({ subject }) => subject)).toEqual(['operator-b']);
    expect(await devices.due([wait()], [])).toEqual([]);
    expect(await devices.due([], ['ios', 'android'])).toEqual([]);
    expect(await devices.due([{ ...wait(), host: '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01' }], ['ios'])).toEqual([]);
  });

  it('skips expired devices and devices whose account email changed', async () => {
    const owner = await signIn('owner-a');
    const operator = await signIn('operator-b');
    await devices.register(owner, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-a' });
    await devices.register(operator, 'operator-b', 'operator-b@example.test', { platform: 'ios', token: 'apns-b' });
    await fixture.seed`update remote_cloud_account set email='renamed@example.test' where subject='owner-a'`;
    await fixture.seed`update remote_notification_device set expires_at=now() where subject='operator-b'`;
    expect(await devices.due([wait()], ['ios'])).toEqual([]);
  });

  it('backs off transient failures while the question is open and starts over for a new attention', async () => {
    const owner = await signIn('owner-a');
    await devices.register(owner, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-a' });
    const next = async (attention = 'attention-1') => (await devices.due([wait('thread-1', attention)], ['ios']))[0];
    const first = await next();
    await devices.complete(first, 'retry');
    expect(await deliveries()).toEqual([
      { device: first.device, thread: 'thread-1', attention: 'attention-1', attempts: 1, finished: false, retryIn: 30 },
    ]);
    expect(await next()).toBeUndefined();
    await fixture.seed`update remote_notification_delivery set retry_at = now()`;
    const second = await next();
    expect(second.attempts).toBe(1);
    await devices.complete(second, 'retry');
    expect((await deliveries())[0]).toMatchObject({ attempts: 2, finished: false, retryIn: 60 });
    await fixture.seed`update remote_notification_delivery set retry_at = now()`;
    const third = await next();
    await devices.complete(third, 'retry');
    expect((await deliveries())[0]).toMatchObject({ attempts: 3, finished: false, retryIn: 90 });
    await fixture.seed`update remote_notification_delivery set retry_at = now()`;
    const fourth = await next();
    expect(fourth.attempts).toBe(3);
    await devices.complete(fourth, 'sent');
    expect(await next()).toBeUndefined();
    const fresh = await next('attention-2');
    expect(fresh.attempts).toBe(0);
    await devices.complete(fresh, 'sent');
    expect(await deliveries()).toEqual([
      { device: first.device, thread: 'thread-1', attention: 'attention-2', attempts: 1, finished: true, retryIn: 30 },
    ]);
    expect(await next('attention-2')).toBeUndefined();
  });

  it('finishes a failed delivery and forgets an unregistered device', async () => {
    const owner = await signIn('owner-a');
    const operator = await signIn('operator-b');
    await devices.register(owner, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-a' });
    await devices.register(operator, 'operator-b', 'operator-b@example.test', { platform: 'ios', token: 'apns-b' });
    const due = await devices.due([wait()], ['ios']);
    const failed = due.find(({ subject }) => subject === 'owner-a') as NotificationDelivery;
    const gone = due.find(({ subject }) => subject === 'operator-b') as NotificationDelivery;
    await devices.complete(failed, 'failed');
    await devices.complete({ ...gone, session: session() }, 'unregistered');
    expect(await stored()).toHaveLength(2);
    await devices.complete(gone, 'unregistered');
    expect((await stored()).map(({ subject }) => subject)).toEqual(['owner-a']);
    expect(await deliveries()).toMatchObject([{ device: failed.device, attempts: 1, finished: true }]);
  });

  it('records nothing for a device that signed out or a host that is gone', async () => {
    const owner = await signIn('owner-a');
    await devices.register(owner, 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-a' });
    const [delivery] = await devices.due([wait()], ['ios']);
    await devices.complete({ ...delivery, session: session() }, 'sent');
    await devices.complete({ ...delivery, host: '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01' }, 'sent');
    expect(await deliveries()).toEqual([]);
  });

  it('drains all pages across hosts, questions and devices before the retry timer fires', async () => {
    const { send, service } = relay();
    const tokens = ['phone-a', 'phone-b', 'phone-c'];
    for (const token of tokens)
      await devices.register(await signIn('owner-a'), 'owner-a', 'owner-a@example.test', { platform: 'ios', token });
    const hosts = await Promise.all(Array.from({ length: 23 }, (_, i) => fixture.host(team, 'Host ' + i)));
    const threads = ['pi', 'acp'].map((id) => ({
      id,
      title: id,
      activity: 'waiting' as const,
      attentionId: Digest.sha256(id),
    }));
    const expected = hosts.flatMap(({ id }) =>
      threads.flatMap((t) => tokens.map((token) => [id, t.id, token].join('/'))),
    );
    service.onModuleInit();
    try {
      for (const { id } of hosts) service.observe(id, { state: 'online', canControl: true, threads });
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(expected.length), { timeout: 4000 });
      expect(
        send.mock.calls.map(([device, target]) => [target.host, target.thread, device.token].join('/')).sort(),
      ).toEqual(expected.sort());
    } finally {
      await service.onModuleDestroy();
    }
  });

  it('is unavailable without a vault or a team database', async () => {
    const withoutVault = build(await fixture.relay());
    expect(withoutVault.enabled).toBe(false);
    await expect(
      withoutVault.register(session(), 'owner-a', 'owner-a@example.test', { platform: 'ios', token: 'apns-a' }),
    ).rejects.toThrow('Notification token storage is unavailable.');
    expect(() => withoutVault.token({} as NotificationDelivery)).toThrow('Notification token storage is unavailable.');
    const withoutDatabase = build(new CloudDatabase(new CloudConfig({})));
    expect(withoutDatabase.enabled).toBe(false);
    await expect(withoutDatabase.remove(session())).resolves.toBeUndefined();
  });
});
