import { Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { CloudPlatform, type CloudNotificationTap, type CloudPushRegistration } from '@pi-kit/remote-platform';
import { RemoteCloudSchema, type RemoteCloud, type RemoteOverview, type RemoteThread } from '@pi-kit/remote-protocol';
import { MobileNotifications } from './mobile-notifications';

describe('MobileNotifications', () => {
  type Connection = { mode: 'browser' | 'paired' | 'mobile'; origin: string };
  type Call = { method: string; body: unknown };

  const origin = 'https://cloud.test';
  const team = '11111111-1111-4111-8111-111111111111';
  const otherTeam = '22222222-2222-4222-8222-222222222222';
  const host = '33333333-3333-4333-8333-333333333333';
  const token = 'mobile_' + 't'.repeat(43);
  const calls: Call[] = [];
  let capabilities: Record<string, boolean>;
  let registrationStatus: number;
  let tap: CloudNotificationTap;
  let registration: CloudPushRegistration;
  let notifications: MobileNotifications;

  const device = {
    native: true,
    name: 'ios',
    watchNotificationTaps: vi.fn(async (watch: CloudNotificationTap) => {
      tap = watch;
    }),
    watchPushRegistration: vi.fn(async (watch: CloudPushRegistration) => {
      registration = watch;
    }),
    takeLaunchNotification: vi.fn(async () => ({})),
    notificationsAllowed: vi.fn(async () => true),
    requestNotifications: vi.fn(async () => true),
    createNotificationChannel: vi.fn(async () => undefined),
    showNotification: vi.fn(async (_notification: { id: number; extra: unknown }) => undefined),
    cancelNotifications: vi.fn(async (_ids: number[]) => undefined),
    removeDeliveredNotifications: vi.fn(async (_ids: number[]) => undefined),
    supportsPush: vi.fn(async () => true),
    registerPush: vi.fn(async () => registration.registered('push-token')),
    unregisterPush: vi.fn(async () => undefined),
    removeDeliveredPushNotifications: vi.fn(async () => undefined),
    closeWorkbench: vi.fn(async () => undefined),
  };
  const connection = signal<Connection | null>(null);
  const cloud = signal<RemoteCloud | null>(null);
  const overview = signal<RemoteOverview | null>(null);
  const navigation = {
    connection,
    cloud,
    overview,
    stale: () => false,
    blocked: () => false,
    openTeam: vi.fn(async (_team: string, _host: string, _thread: string) => true),
    openPersonal: vi.fn(),
    unavailable: vi.fn(),
  };

  const waiting = (id: string, attentionId?: string): RemoteThread => ({
    id,
    title: 'Fix the build',
    activity: 'waiting',
    ...(attentionId ? { attentionId } : {}),
  });
  const account = (threads: RemoteThread[]): RemoteCloud => ({
    teams: [{ id: team, name: 'Studio', role: 'operator' }],
    remotes: [
      { id: host, name: 'Mac Studio', connected: true, canControl: true, teamId: team, running: 0, waiting: threads },
    ],
    subject: 'alice',
    personal: false,
    canCreateTeam: true,
  });
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn++) {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  const start = async (threads: RemoteThread[]): Promise<void> => {
    notifications = TestBed.inject(MobileNotifications);
    notifications.connect(TestBed.inject(Injector), navigation);
    CloudHttp.setMobileSession({ origin, token });
    connection.set({ mode: 'mobile', origin });
    cloud.set(account(threads));
    await settle();
  };
  const shown = (): unknown[] => device.showNotification.mock.calls.map(([notification]) => notification.extra);
  const target = (thread: string, where: string = team) => ({
    type: 'pi-kit.session-attention',
    origin,
    team: where,
    host,
    thread,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    calls.length = 0;
    device.name = 'ios';
    registrationStatus = 204;
    capabilities = { ios: false };
    localStorage.clear();
    localStorage.setItem('pi-kit.session-notifications', 'on');
    connection.set(null);
    cloud.set(null);
    overview.set(null);
    vi.stubGlobal('fetch', (_input: RequestInfo | URL, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push({ method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      return Promise.resolve(
        method === 'GET'
          ? Response.json(capabilities)
          : new Response(null, { status: method === 'PUT' ? registrationStatus : 204 }),
      );
    });
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useValue: device }] });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    CloudHttp.setMobileSession();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('local notifications', () => {
    it('keeps every open question in the Cloud feed and remembers each alert across launches', async () => {
      const pending = Array.from({ length: 317 }, (_, i) => waiting('thread-' + i, 'a'.repeat(64)));
      const feed = RemoteCloudSchema.parse(account(pending));
      await start(feed.remotes[0].waiting);
      expect(shown()).toEqual(pending.map(({ id }) => target(id)));
      cloud.set(feed);
      await settle();
      expect(shown()).toHaveLength(pending.length);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useValue: device }] });
      await start(pending);
      expect(shown()).toHaveLength(pending.length);
      cloud.set(account([]));
      await settle();
      expect(device.removeDeliveredNotifications.mock.lastCall?.[0]).toHaveLength(pending.length);
    });

    it('notifies once for a session that waits, again when it waits for something new, and clears it afterwards', async () => {
      await start([waiting('thread-1', 'first')]);

      expect(notifications.mode()).toBe('local');
      expect(shown()).toEqual([target('thread-1')]);

      cloud.set(account([waiting('thread-1', 'first')]));
      await settle();
      expect(shown()).toHaveLength(1);

      cloud.set(account([waiting('thread-1', 'second')]));
      await settle();
      expect(shown()).toHaveLength(2);
      const [first, second] = device.showNotification.mock.calls.map(([notification]) => notification.id);
      expect(second).toBe(first);

      cloud.set(account([]));
      await settle();
      expect(device.removeDeliveredNotifications).toHaveBeenLastCalledWith([first]);
    });

    it('notifies nobody about sessions they may only watch', async () => {
      notifications = TestBed.inject(MobileNotifications);
      notifications.connect(TestBed.inject(Injector), navigation);
      connection.set({ mode: 'mobile', origin });
      cloud.set({ ...account([waiting('thread-1')]), teams: [{ id: team, name: 'Studio', role: 'viewer' }] });
      await settle();

      expect(shown()).toEqual([]);
    });
  });

  describe('push', () => {
    it.each(['ios', 'android'])(
      'registers %s, avoids duplicate alerts and opens the waiting ACP thread',
      async (platform) => {
        device.name = platform;
        capabilities = { [platform]: true };

        await start([waiting('acp-thread', 'first'), waiting('thread-2')]);

        expect(device.registerPush).toHaveBeenCalledTimes(1);
        expect(calls).toContainEqual({ method: 'PUT', body: { platform, token: 'push-token' } });
        if (platform === 'android')
          expect(device.createNotificationChannel).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'session-attention' }),
          );
        expect(notifications.mode()).toBe('push');
        expect(shown()).toEqual([target('thread-2')]);

        const data = target('acp-thread');
        tap(7, platform === 'ios' ? { ...data, aps: { alert: { title: 'Session needs input' } } } : data);
        await settle();
        expect(navigation.openTeam).toHaveBeenCalledWith(team, host, 'acp-thread');
      },
    );

    it('falls back to local alerts when a rotated token cannot be saved and retries on refresh', async () => {
      capabilities = { ios: true };
      const pending = waiting('acp-thread', 'first');
      await start([pending]);
      registrationStatus = 503;
      registration.registered('replacement');
      await settle();
      expect(calls.at(-1)).toEqual({ method: 'PUT', body: { platform: 'ios', token: 'replacement' } });
      expect(notifications.mode()).toBe('local');
      expect(shown()).toEqual([target('acp-thread')]);

      registrationStatus = 204;
      await vi.advanceTimersByTimeAsync(60_001);
      cloud.set(account([pending]));
      await settle();
      expect(device.registerPush).toHaveBeenCalledTimes(2);
      expect(notifications.mode()).toBe('push');
      expect(shown()).toHaveLength(1);
    });

    it('does not register or notify before the user enables alerts', async () => {
      localStorage.removeItem('pi-kit.session-notifications');
      capabilities = { ios: true };
      await start([waiting('acp-thread', 'first')]);
      expect(device.registerPush).not.toHaveBeenCalled();
      expect(shown()).toEqual([]);
    });

    it('asks Cloud once per connection while the registration is fresh', async () => {
      capabilities = { ios: true };
      await start([]);

      cloud.set(account([waiting('thread-1')]));
      await settle();

      expect(calls.filter(({ method }) => method === 'GET')).toHaveLength(1);
      expect(device.registerPush).toHaveBeenCalledTimes(1);
    });

    it('stays with local notifications where Cloud cannot push to the device', async () => {
      await start([waiting('thread-1', 'first')]);

      expect(device.registerPush).not.toHaveBeenCalled();
      expect(notifications.mode()).toBe('local');
    });
  });

  describe('leaving', () => {
    it('removes what it showed and its registration, and shows nothing more for that connection', async () => {
      await start([waiting('thread-1', 'first')]);
      const [id] = device.showNotification.mock.calls.map(([notification]) => notification.id);

      await notifications.disconnect();

      expect(device.cancelNotifications).toHaveBeenCalledWith([id]);
      expect(calls).toContainEqual({ method: 'DELETE', body: undefined });
      expect(device.unregisterPush).toHaveBeenCalledTimes(1);

      cloud.set(account([waiting('thread-1', 'first'), waiting('thread-2')]));
      await settle();

      expect(shown()).toHaveLength(1);
    });

    it('notifies again once another connection is active', async () => {
      await start([waiting('thread-1', 'first')]);
      await notifications.disconnect();
      connection.set(null);
      await settle();

      connection.set({ mode: 'mobile', origin });
      cloud.set(account([waiting('thread-1', 'first')]));
      await settle();

      expect(shown()).toHaveLength(2);
    });

    it('notifies again when the person stays signed in after all', async () => {
      await start([waiting('thread-1', 'first')]);
      await notifications.disconnect();

      notifications.resume();
      cloud.set(account([waiting('thread-1', 'first')]));
      await settle();

      expect(shown()).toHaveLength(2);
    });
  });

  describe('taps', () => {
    it('opens the session of a team the person can work in', async () => {
      await start([]);

      tap(7, target('thread-1'));
      await settle();

      expect(navigation.openTeam).toHaveBeenCalledWith(team, host, 'thread-1');
      expect(navigation.unavailable).not.toHaveBeenCalled();
    });

    it('says that the session is unavailable for a team the person is no longer in', async () => {
      await start([]);

      tap(8, target('thread-1', otherTeam));
      await settle();

      expect(navigation.openTeam).not.toHaveBeenCalled();
      expect(navigation.unavailable).toHaveBeenCalledTimes(1);
    });

    it('keeps the tap of a signed-out device until that Cloud is signed in again', async () => {
      await start([]);
      connection.set(null);
      await settle();

      tap(9, target('thread-1'));
      await settle();
      expect(navigation.openTeam).not.toHaveBeenCalled();

      connection.set({ mode: 'mobile', origin });
      await settle();

      expect(navigation.openTeam).toHaveBeenCalledWith(team, host, 'thread-1');
    });
  });
});
