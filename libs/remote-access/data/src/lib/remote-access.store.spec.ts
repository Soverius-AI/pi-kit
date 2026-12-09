import { TestBed } from '@angular/core/testing';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { AccessPolicy } from './access/access-state';
import { RemoteAccessStore, type RemoteAccessStoreType } from './remote-access.store';

describe('RemoteAccessStore', () => {
  type Call = { method: string; path: string; origin: string; authorization: string | null; body: string | null };
  type Answer = () => Response | Promise<Response>;

  const cloud = 'https://cloud.example.com';
  const token = 'mobile_' + 't'.repeat(43);
  const calls: Call[] = [];
  const answers = new Map<string, Answer>();
  const order: string[] = [];

  const answer = (path: string, reply: Answer): void => void answers.set(path, reply);
  const sent = (path: string): Call[] => calls.filter((call) => call.path === path);
  const browserSession = (expiresAt: number | null, patch: Record<string, unknown> = {}): void =>
    answer('/api/remote/auth/session', () =>
      Response.json({ signInEnabled: true, signInOrigin: cloud, expiresAt, ...patch }),
    );
  const saved = (expiresAt: number, renewUntil?: number): string =>
    JSON.stringify({ mode: 'mobile', origin: cloud, session: { token, expiresAt, renewUntil } });
  const phone = (session?: string) => ({
    native: true,
    name: 'ios' as const,
    loadSession: vi.fn(() => Promise.resolve(session)),
    saveSession: vi.fn((_value: string) => Promise.resolve()),
    clearSession: vi.fn(() => Promise.resolve()),
  });
  const open = (platform?: Partial<CloudPlatform>): RemoteAccessStoreType => {
    TestBed.configureTestingModule({
      providers: [
        platform
          ? { provide: CloudPlatform, useValue: platform }
          : { provide: CloudPlatform, useClass: WebCloudPlatform },
      ],
    });
    return TestBed.inject(RemoteAccessStore);
  };
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 3; turn++) {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
    order.length = 0;
    answers.clear();
    localStorage.clear();
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), window.location.origin);
      calls.push({
        method: init.method ?? 'GET',
        path: url.pathname,
        origin: url.origin,
        authorization: new Headers(init.headers).get('Authorization'),
        body: typeof init.body === 'string' ? init.body : null,
      });
      order.push(url.pathname);
      return Promise.resolve().then(answers.get(url.pathname) ?? (() => new Response(null, { status: 204 })));
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    CloudHttp.setMobileSession();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('restore in the browser', () => {
    it('connects with the browser session the relay still accepts', async () => {
      const expiresAt = Date.now() + 60_000;
      browserSession(expiresAt, { registrationEnabled: true, accountSecurityUrl: 'https://id.example.com/security' });
      const store = open();

      await store.restore();

      expect(store.connection()).toEqual({ mode: 'browser', origin: window.location.origin, session: { expiresAt } });
      expect(store.error()).toBeNull();
      expect(store.expired()).toBe(false);
      expect(store.browserRegistrationUrl()).toBe(cloud + '/api/remote/auth/register');
      expect(store.accountSecurityUrl()).toBe('https://id.example.com/security');
    });

    it('stays signed out without a browser session', async () => {
      browserSession(null);
      const store = open();

      await store.restore();

      expect(store.connection()).toBeNull();
      expect(store.error()).toBeNull();
      expect(store.browserRegistrationUrl()).toBe('');
    });

    it('stays signed out with a browser session that is already over', async () => {
      browserSession(Date.now() - 1);
      const store = open();

      await store.restore();

      expect(store.connection()).toBeNull();
    });

    it.each([...AccessPolicy.signInProblems])('explains the sign-in result %s', async (result, key) => {
      browserSession(null);
      const store = open();

      await store.restore(result);

      expect(store.connection()).toBeNull();
      expect(store.error()).toEqual({ key });
    });

    it('reports no problem for a sign-in result it does not know, or once a session is active', async () => {
      browserSession(null);
      const unknown = open();
      await unknown.restore('surprise');
      expect(unknown.error()).toBeNull();

      TestBed.resetTestingModule();
      browserSession(Date.now() + 60_000);
      const active = open();
      await active.restore('denied');
      expect(active.connection()).not.toBeNull();
      expect(active.error()).toBeNull();
    });

    it('asks the relay once, however often it is restored', async () => {
      browserSession(Date.now() + 60_000);
      const store = open();

      const first = store.restore();
      const second = store.restore('denied');
      await Promise.all([first, second]);
      await store.restore();

      expect(second).toBe(first);
      expect(sent('/api/remote/auth/session')).toHaveLength(1);
      expect(store.error()).toBeNull();
    });

    it.each([
      ['refuses', () => new Response(null, { status: 503 })],
      [
        'cannot be reached',
        () => {
          throw new TypeError('offline');
        },
      ],
      ['answers something else', () => Response.json({ signedIn: true })],
    ])('stays signed out when the relay %s', async (_, reply) => {
      answer('/api/remote/auth/session', reply);
      const store = open();

      await store.restore('denied');

      expect(store.connection()).toBeNull();
      expect(store.unreachable()).toBe(true);
      expect(store.error()).toEqual({ key: 'cloud.access.entry.unreachable' });
      expect(store.signInUrl()).toBe('');
    });

    it('asks the relay again after a failed probe and signs in once it answers', async () => {
      const expiresAt = Date.now() + 60_000;
      answer('/api/remote/auth/session', () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      });
      const store = open();

      await store.restore();
      expect(store.connection()).toBeNull();
      expect(store.unreachable()).toBe(true);

      browserSession(expiresAt);
      await store.restore();

      expect(sent('/api/remote/auth/session')).toHaveLength(2);
      expect(store.connection()).toEqual({ mode: 'browser', origin: window.location.origin, session: { expiresAt } });
      expect(store.unreachable()).toBe(false);
      expect(store.error()).toBeNull();
      expect(store.cloudOrigin()).toBe(cloud);

      await store.restore();
      expect(sent('/api/remote/auth/session')).toHaveLength(2);
    });

    it('tells the relay the language of a signed-in browser', async () => {
      browserSession(Date.now() + 60_000);
      const store = open();
      await store.restore();
      expect(sent('/api/remote/cloud/account/locale')).toEqual([]);

      await settle();

      expect(sent('/api/remote/cloud/account/locale')).toEqual([
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ locale: 'en' }), authorization: null }),
      ]);
    });
  });

  describe('restore in the app', () => {
    it('connects with the saved session and sends its token to Cloud', async () => {
      const expiresAt = Date.now() + 3_600_000;
      const platform = phone(saved(expiresAt));
      const store = open(platform);

      await store.restore();

      expect(store.connection()).toEqual({ mode: 'mobile', origin: cloud, session: { token, expiresAt } });
      expect(store.restoring()).toBe(false);
      expect(store.error()).toBeNull();
      expect(sent('/api/remote/auth/session')).toEqual([]);
      await new CloudHttp().response('');
      expect(sent('/api/remote/cloud')).toEqual([
        expect.objectContaining({ method: 'GET', origin: cloud, authorization: 'Bearer ' + token }),
      ]);
    });

    it('is restoring until the app has answered, and reads the saved session once', async () => {
      const platform = phone(saved(Date.now() + 3_600_000));
      const store = open(platform);

      const first = store.restore();
      expect(store.restoring()).toBe(true);
      const second = store.restore();
      await Promise.all([first, second]);

      expect(store.restoring()).toBe(false);
      expect(platform.loadSession).toHaveBeenCalledTimes(1);
    });

    it('stays signed out without a saved session', async () => {
      const platform = phone();
      const store = open(platform);

      await store.restore();

      expect(store.connection()).toBeNull();
      expect(store.error()).toBeNull();
      expect(store.restoring()).toBe(false);
      expect(platform.clearSession).not.toHaveBeenCalled();
    });

    it('drops a saved session that is over', async () => {
      const platform = phone(saved(Date.now() - 1));
      const store = open(platform);

      await store.restore();

      expect(store.connection()).toBeNull();
      expect(store.error()).toBeNull();
      expect(platform.clearSession).toHaveBeenCalledTimes(1);
    });

    it('reports that the saved session could not be restored', async () => {
      const store = open({ ...phone(), loadSession: () => Promise.reject(new Error('keychain locked')) });

      await store.restore();

      expect(store.connection()).toBeNull();
      expect(store.error()).toEqual({ key: 'cloud.access.restoreFailed' });
      expect(store.restoring()).toBe(false);
    });

    it('tells Cloud the language with the mobile token', async () => {
      const store = open(phone(saved(Date.now() + 3_600_000)));
      await store.restore();

      await settle();

      expect(sent('/api/remote/cloud/account/locale')).toEqual([
        expect.objectContaining({ method: 'PUT', origin: cloud, authorization: 'Bearer ' + token }),
      ]);
    });
  });

  describe('signOut in the browser', () => {
    const signedIn = async (): Promise<RemoteAccessStoreType> => {
      browserSession(Date.now() + 60_000);
      const store = open();
      await store.restore();
      await settle();
      return store;
    };

    it('ends the browser session on the relay and disconnects', async () => {
      const store = await signedIn();

      await expect(store.signOut()).resolves.toBe(true);

      expect(sent('/api/remote/auth/logout')).toEqual([expect.objectContaining({ method: 'POST' })]);
      expect(store.connection()).toBeNull();
      expect(store.expired()).toBe(false);
      expect(store.error()).toBeNull();
    });

    it.each([
      ['refuses', () => new Response(null, { status: 500 })],
      [
        'cannot be reached',
        () => {
          throw new TypeError('offline');
        },
      ],
    ])('stays connected and says so when the relay %s', async (_, reply) => {
      const store = await signedIn();
      const connection = store.connection();
      answer('/api/remote/auth/logout', reply);

      await expect(store.signOut()).resolves.toBe(false);

      expect(store.connection()).toBe(connection);
      expect(store.error()).toEqual({ key: 'cloud.access.signOut.failed' });
    });

    it('runs what was registered for sign-out before the session ends, even when one of them fails', async () => {
      const store = await signedIn();
      order.length = 0;
      store.beforeSignOut(() => Promise.reject(new Error('push registration')));
      store.beforeSignOut(async () => {
        order.push('departure');
      });

      await expect(store.signOut()).resolves.toBe(true);

      expect(order).toEqual(['departure', '/api/remote/auth/logout']);
    });

    it('has nothing to end on the relay when nothing is connected', async () => {
      browserSession(null);
      const store = open();
      await store.restore();

      await expect(store.signOut()).resolves.toBe(true);

      expect(sent('/api/remote/auth/logout')).toEqual([]);
      expect(store.connection()).toBeNull();
    });
  });

  describe('signOut in the app', () => {
    const signedIn = async (platform: Partial<CloudPlatform>): Promise<RemoteAccessStoreType> => {
      const store = open(platform);
      await store.restore();
      await settle();
      order.length = 0;
      return store;
    };

    it('runs what was registered for sign-out before it revokes the token', async () => {
      const platform = phone(saved(Date.now() + 3_600_000));
      const store = await signedIn(platform);
      store.beforeSignOut(async () => {
        await new CloudHttp().response('/push', { method: 'DELETE' });
        order.push('departure');
      });

      const signingOut = store.signOut();
      expect(store.signingOut()).toBe(true);
      await expect(signingOut).resolves.toBe(true);

      expect(order).toEqual(['/api/remote/cloud/push', 'departure', '/api/remote/auth/mobile/logout']);
      expect(sent('/api/remote/cloud/push')[0].authorization).toBe('Bearer ' + token);
      expect(sent('/api/remote/auth/mobile/logout')).toEqual([
        expect.objectContaining({ method: 'POST', origin: cloud, authorization: 'Bearer ' + token }),
      ]);
      expect(platform.clearSession).toHaveBeenCalledTimes(1);
      expect(store.connection()).toBeNull();
      expect(store.expired()).toBe(false);
      expect(store.error()).toBeNull();
      expect(store.signingOut()).toBe(false);
      expect(new CloudHttp().url('')).toBe('/api/remote/cloud');
    });

    it.each([
      ['refuses', () => new Response(null, { status: 500 })],
      [
        'cannot be reached',
        () => {
          throw new TypeError('offline');
        },
      ],
    ])('signs out on the device and says the relay did not confirm when it %s', async (_, reply) => {
      const platform = phone(saved(Date.now() + 3_600_000));
      const store = await signedIn(platform);
      answer('/api/remote/auth/mobile/logout', reply);

      await expect(store.signOut()).resolves.toBe(true);

      expect(store.connection()).toBeNull();
      expect(store.error()).toEqual({ key: 'cloud.access.signOut.unconfirmed' });
      expect(platform.clearSession).toHaveBeenCalledTimes(1);
      expect(store.signingOut()).toBe(false);
    });

    it('takes a token the relay no longer knows as revoked', async () => {
      const store = await signedIn(phone(saved(Date.now() + 3_600_000)));
      answer('/api/remote/auth/mobile/logout', () => new Response(null, { status: 401 }));

      await expect(store.signOut()).resolves.toBe(true);

      expect(store.connection()).toBeNull();
      expect(store.error()).toBeNull();
    });

    it('stays connected and says so when the device cannot remove the saved session', async () => {
      const store = await signedIn({
        ...phone(saved(Date.now() + 3_600_000)),
        clearSession: () => Promise.reject(new Error('keychain locked')),
      });
      const connection = store.connection();

      await expect(store.signOut()).resolves.toBe(false);

      expect(store.connection()).toBe(connection);
      expect(store.error()).toEqual({ key: 'cloud.access.signOut.failed' });
      expect(store.signingOut()).toBe(false);
    });
  });

  describe('mobile renewal', () => {
    it('renews the session once it enters the renewal window and moves its expiry', async () => {
      const now = Date.now();
      const renewed = now + 30 * 60_000;
      const platform = phone(saved(now + 6 * 60_000, now + 3_600_000));
      answer('/api/remote/auth/mobile/renew', () => Response.json({ expiresAt: renewed }));
      const store = open(platform);
      await store.restore();
      await settle();

      await vi.advanceTimersByTimeAsync(55_000);
      expect(sent('/api/remote/auth/mobile/renew')).toEqual([]);

      await vi.advanceTimersByTimeAsync(AccessPolicy.renewalCheckMs);
      await settle();
      expect(sent('/api/remote/auth/mobile/renew')).toEqual([
        expect.objectContaining({ method: 'POST', origin: cloud, authorization: 'Bearer ' + token }),
      ]);
      expect(store.connection()?.session.expiresAt).toBe(renewed);
      expect(platform.saveSession).toHaveBeenCalledWith(saved(renewed, now + 3_600_000));

      await vi.advanceTimersByTimeAsync(6 * 60_000);
      expect(store.connection()).not.toBeNull();
      expect(store.expired()).toBe(false);
      expect(sent('/api/remote/auth/mobile/renew')).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(sent('/api/remote/auth/mobile/renew').length).toBeGreaterThan(1);
    });

    it('renews a session it restores inside the renewal window at once', async () => {
      const now = Date.now();
      answer('/api/remote/auth/mobile/renew', () => Response.json({ expiresAt: now + 30 * 60_000 }));
      const store = open(phone(saved(now + 60_000, now + 3_600_000)));
      await store.restore();

      await settle();

      expect(sent('/api/remote/auth/mobile/renew')).toHaveLength(1);
      expect(store.connection()?.session.expiresAt).toBe(now + 30 * 60_000);
    });

    it('keeps the session as it is when the relay cannot renew it now', async () => {
      const now = Date.now();
      answer('/api/remote/auth/mobile/renew', () => new Response(null, { status: 503 }));
      const store = open(phone(saved(now + 4 * 60_000, now + 3_600_000)));
      await store.restore();

      await settle();

      expect(sent('/api/remote/auth/mobile/renew')).toHaveLength(1);
      expect(store.connection()?.session.expiresAt).toBe(now + 4 * 60_000);
      expect(store.expired()).toBe(false);
    });

    it('asks for no renewal of a session that cannot be renewed', async () => {
      const store = open(phone(saved(Date.now() + 60_000)));
      await store.restore();

      await settle();
      await vi.advanceTimersByTimeAsync(30_000);

      expect(sent('/api/remote/auth/mobile/renew')).toEqual([]);
    });

    it('expires the session and removes it from the device when the relay rejects the renewal', async () => {
      const now = Date.now();
      const platform = phone(saved(now + 60_000, now + 3_600_000));
      answer('/api/remote/auth/mobile/renew', () => new Response(null, { status: 401 }));
      const store = open(platform);
      await store.restore();

      await settle();

      expect(sent('/api/remote/auth/mobile/renew')).toHaveLength(1);
      expect(store.connection()).toBeNull();
      expect(store.expired()).toBe(true);
      expect(platform.clearSession).toHaveBeenCalledTimes(1);
      expect(new CloudHttp().url('')).toBe('/api/remote/cloud');
    });
  });

  describe('session expiry', () => {
    it('ends a browser session when its time is up', async () => {
      browserSession(Date.now() + 60_000);
      const store = open();
      await store.restore();
      await settle();

      await vi.advanceTimersByTimeAsync(59_999);
      expect(store.connection()).not.toBeNull();

      await vi.advanceTimersByTimeAsync(1);
      expect(store.connection()).toBeNull();
      expect(store.expired()).toBe(true);
      expect(store.error()).toBeNull();
    });

    it('ends a mobile session when its time is up and removes it from the device', async () => {
      const platform = phone(saved(Date.now() + 60_000));
      const store = open(platform);
      await store.restore();
      await settle();

      await vi.advanceTimersByTimeAsync(60_000);
      await settle();

      expect(store.connection()).toBeNull();
      expect(store.expired()).toBe(true);
      expect(platform.clearSession).toHaveBeenCalledTimes(1);
    });

    it('leaves the saved session on the device when the connection ends without expiring', async () => {
      const platform = phone(saved(Date.now() + 60_000));
      const store = open(platform);
      await store.restore();
      await settle();

      store.terminate();
      await settle();

      expect(store.expired()).toBe(false);
      expect(platform.clearSession).not.toHaveBeenCalled();
    });

    it('expires only the connection that is still active', async () => {
      browserSession(Date.now() + 60_000);
      const store = open();
      await store.restore();
      const first = store.connection()!;
      const second = store.activate({
        mode: 'browser',
        origin: first.origin,
        session: { expiresAt: Date.now() + 500 },
      });

      store.expireSession(first);
      expect(store.connection()).toBe(second);

      await vi.advanceTimersByTimeAsync(500);
      expect(store.connection()).toBeNull();
      expect(store.expired()).toBe(true);
    });

    it('is no longer expired once a new connection is active', async () => {
      browserSession(Date.now() + 1000);
      const store = open();
      await store.restore();
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.expired()).toBe(true);

      store.activate({ mode: 'browser', origin: cloud, session: { expiresAt: Date.now() + 60_000 } });

      expect(store.expired()).toBe(false);
    });
  });

  describe('signInUrl', () => {
    it('is the sign-in address of the relay, and asks for another account on request', async () => {
      browserSession(null);
      const store = open();
      await store.restore();

      expect(store.signInUrl()).toBe(cloud + '/api/remote/auth/login');

      store.requestAccountSwitch();
      expect(store.signInUrl()).toBe(cloud + '/api/remote/auth/login?switch=1');

      store.keepAccount();
      expect(store.signInUrl()).toBe(cloud + '/api/remote/auth/login');
    });

    it('stops asking for another account once a connection is active', async () => {
      browserSession(null);
      const store = open();
      await store.restore();
      store.requestAccountSwitch();

      store.activate({ mode: 'browser', origin: cloud, session: { expiresAt: Date.now() + 60_000 } });

      expect(store.signInUrl()).toBe(cloud + '/api/remote/auth/login');
    });

    it('is empty when the relay offers no sign-in', async () => {
      browserSession(null, { signInEnabled: false });
      const store = open();
      await store.restore();
      store.requestAccountSwitch();

      expect(store.signInUrl()).toBe('');
    });
  });

  describe('pairing', () => {
    const code = 'c'.repeat(43);
    const session = (): { token: string; expiresAt: number } => ({
      token: 'p'.repeat(43),
      expiresAt: Date.now() + 60_000,
    });

    it('connects to the computer that accepts the code and disconnects from it again', async () => {
      const paired = session();
      answer('/api/remote/pair', () => Response.json(paired));
      const store = open();

      const connection = await store.pair(cloud + '/', ` ${code} `);

      expect(connection).toEqual({ mode: 'paired', origin: cloud, session: paired });
      expect(store.connection()).toBe(connection);
      expect(store.connecting()).toBe(false);
      expect(sent('/api/remote/pair')).toEqual([
        expect.objectContaining({ method: 'POST', origin: cloud, body: JSON.stringify({ code }) }),
      ]);

      await expect(store.signOut()).resolves.toBe(true);
      expect(sent('/api/remote/pair/disconnect')).toEqual([
        expect.objectContaining({ method: 'POST', origin: cloud, authorization: 'Bearer ' + paired.token }),
      ]);
      expect(store.connection()).toBeNull();
    });

    it.each([
      [401, 'cloud.access.pairing.invalidCode'],
      [400, 'cloud.access.pairing.missingCode'],
      [500, 'cloud.access.pairing.failed'],
    ])('explains a pairing the computer answers with %i', async (status, key) => {
      answer('/api/remote/pair', () => new Response(null, { status }));
      const store = open();

      await expect(store.pair(cloud, code)).rejects.toMatchObject({ detail: { key } });

      expect(store.connection()).toBeNull();
      expect(store.error()).toBeNull();
      expect(store.connecting()).toBe(false);
    });

    it('explains an address that is no Cloud address, and a computer that cannot be reached', async () => {
      const store = open();
      await expect(store.pair('http://cloud.example.com', code)).rejects.toMatchObject({
        detail: { key: 'cloud.access.pairing.address' },
      });
      expect(sent('/api/remote/pair')).toEqual([]);

      answer('/api/remote/pair', () => {
        throw new TypeError('offline');
      });
      await expect(store.pair(cloud, code)).rejects.toMatchObject({
        detail: { key: 'cloud.access.pairing.unreachable' },
      });
      expect(store.connecting()).toBe(false);
    });
  });
});
