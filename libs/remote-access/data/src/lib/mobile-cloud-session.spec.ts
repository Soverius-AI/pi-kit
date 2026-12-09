import { TestBed } from '@angular/core/testing';
import { CloudNativeError, CloudPlatform } from '@pi-kit/remote-platform';
import { MobileCloudSession } from './mobile-cloud-session';

describe('MobileCloudSession', () => {
  const origin = 'https://cloud.example.com';
  const answers: Record<string, unknown> = {
    '/session': { signInEnabled: true, signInOrigin: origin, expiresAt: null },
    '/mobile/exchange': { token: 'mobile_' + 't'.repeat(43), expiresAt: Date.now() + 60_000 },
    '/mobile/logout': {},
  };
  const requested: string[] = [];
  const session = (platform: Partial<CloudPlatform>) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useValue: platform }] });
    return TestBed.inject(MobileCloudSession);
  };
  const approved = (login: string) =>
    Promise.resolve(
      'ai.soverius.pikit.remote:/auth?' +
        new URLSearchParams({ state: new URL(login).searchParams.get('state') ?? '', code: 'c'.repeat(43) }),
    );

  beforeEach(() => {
    requested.length = 0;
    localStorage.clear();
    vi.stubGlobal('fetch', (url: string) => {
      const path = url.slice((origin + '/api/remote/auth').length);
      requested.push(path);
      return Promise.resolve(Response.json(answers[path]));
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reports the sentence of the code the app rejected the work sign-in with', async () => {
    const mobile = session({ signIn: () => Promise.reject(new CloudNativeError('sign-in.already-open')) });
    await expect(mobile.signIn(origin, false)).rejects.toMatchObject({
      detail: { key: 'cloud.access.nativeErrors.signIn.alreadyOpen' },
    });
    expect(requested).toEqual(['/session']);
  });

  it('reports that sign-in failed when the app gives no known code', async () => {
    const mobile = session({ signIn: () => Promise.reject(new CloudNativeError('unknown')) });
    await expect(mobile.signIn(origin, false)).rejects.toMatchObject({ detail: { key: 'cloud.access.signIn.failed' } });
  });

  it('reports the sentence of the code the app rejected the session with and revokes it', async () => {
    const mobile = session({
      signIn: approved,
      saveSession: () => Promise.reject(new CloudNativeError('session.not-saved')),
    });
    await expect(mobile.signIn(origin, false)).rejects.toMatchObject({
      detail: { key: 'cloud.access.nativeErrors.session.notSaved' },
    });
    expect(requested).toEqual(['/session', '/mobile/exchange', '/mobile/logout']);
    expect(mobile.savedOrigin()).toBe('');
  });

  it('reports that the session was not saved when the app gives no known code', async () => {
    const mobile = session({ signIn: approved, saveSession: () => Promise.reject(new CloudNativeError('unknown')) });
    await expect(mobile.signIn(origin, false)).rejects.toMatchObject({
      detail: { key: 'cloud.access.signIn.notSaved' },
    });
  });

  it('signs in once the app saved the session', async () => {
    const saved: string[] = [];
    const mobile = session({
      signIn: approved,
      saveSession: (value) => {
        saved.push(value);
        return Promise.resolve();
      },
    });
    const connection = await mobile.signIn(origin, false);
    expect(connection).toMatchObject({ mode: 'mobile', origin });
    expect(saved).toEqual([JSON.stringify(connection)]);
    expect(mobile.savedOrigin()).toBe(origin);
  });

  it('says that the account was deleted when its sign-in account still awaits removal', async () => {
    const signIn = (login: string) =>
      Promise.resolve(
        'ai.soverius.pikit.remote:/auth?' +
          new URLSearchParams({ state: new URL(login).searchParams.get('state') ?? '', error: 'account-deleted' }),
      );

    await expect(session({ signIn }).signIn(origin, false)).rejects.toMatchObject({
      detail: { key: 'cloud.access.signIn.accountDeleted' },
    });
  });

  it('forgets the saved session and the Cloud address the person chose', async () => {
    const clearSession = vi.fn(() => Promise.resolve());
    localStorage.setItem('pi-kit.cloud.origin', origin);

    await session({ clearSession }).forget();

    expect(clearSession).toHaveBeenCalledOnce();
    expect(localStorage.getItem('pi-kit.cloud.origin')).toBeNull();
  });

  it('reads the privacy policy a Cloud names, and none where it names none or cannot be reached', async () => {
    const cloud = session({});
    expect(await cloud.privacyUrl(origin)).toBe('');
    answers['/session'] = {
      signInEnabled: true,
      signInOrigin: origin,
      privacyUrl: 'https://example.com/privacy',
      expiresAt: null,
    };
    expect(await cloud.privacyUrl(origin)).toBe('https://example.com/privacy');
    answers['/session'] = { signInEnabled: true, signInOrigin: origin, expiresAt: null };
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    await expect(cloud.privacyUrl(origin)).rejects.toBeDefined();
  });

  it('removes a saved session the device can never read, once it has reported it', async () => {
    const clearSession = vi.fn(async () => undefined);
    const mobile = session({
      loadSession: () => Promise.reject(new CloudNativeError('session.corrupt')),
      clearSession,
    });
    await expect(mobile.restore()).rejects.toMatchObject({ code: 'session.corrupt' });
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it('reports a damaged session even when the device cannot remove it', async () => {
    const mobile = session({
      loadSession: () => Promise.reject(new CloudNativeError('session.corrupt')),
      clearSession: () => Promise.reject(new CloudNativeError('session.not-removed')),
    });
    await expect(mobile.restore()).rejects.toMatchObject({ code: 'session.corrupt' });
  });

  it('keeps a saved session the device could not read this time', async () => {
    const clearSession = vi.fn(async () => undefined);
    const mobile = session({
      loadSession: () => Promise.reject(new CloudNativeError('session.not-read')),
      clearSession,
    });
    await expect(mobile.restore()).rejects.toMatchObject({ code: 'session.not-read' });
    expect(clearSession).not.toHaveBeenCalled();
  });
});
