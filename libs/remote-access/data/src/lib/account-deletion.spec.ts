import { TestBed } from '@angular/core/testing';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { REMOTE_MOBILE_CALLBACK, type AccountDeletionPreview } from '@pi-kit/remote-protocol';
import { AccountDeletionIntent, AccountDeletionStore, type AccountDeletionStoreType } from './account-deletion';
import { RemoteAccessStore, type RemoteAccessStoreType, type RemoteMobileConnection } from './remote-access.store';

describe('AccountDeletionStore', () => {
  type Call = { method: string; path: string; search: string; authorization: string | null; body: unknown };
  type Answer = () => Response | Promise<Response>;

  const cloud = 'https://cloud.example.com';
  const deletion = '/api/remote/cloud/account/deletion';
  const studio = '11111111-1111-4111-8111-111111111111';
  const lab = '22222222-2222-4222-8222-222222222222';
  const token = 'mobile_' + 't'.repeat(43);
  const calls: Call[] = [];
  const answers = new Map<string, Answer>();
  const plan = (patch: Partial<AccountDeletionPreview> = {}): AccountDeletionPreview => ({
    email: 'Alice@example.com',
    teams: [{ id: studio, name: 'Studio', otherMembers: 2, computers: 1 }],
    memberships: 2,
    identity: 'deleted',
    signIn: 'recent',
    ...patch,
  });
  const answer = (method: string, path: string, reply: Answer): void => void answers.set(`${method} ${path}`, reply);
  const sent = (method: string, path: string): Call[] =>
    calls.filter((call) => call.method === method && call.path === path);
  const refuse = (status: number, code: string): Response =>
    Response.json({ statusCode: status, message: 'Refused by the relay.', code }, { status });
  const phone = () => ({
    native: true,
    name: 'ios' as const,
    loadSession: vi.fn(() => Promise.resolve(undefined)),
    saveSession: vi.fn((_value: string) => Promise.resolve()),
    clearSession: vi.fn(() => Promise.resolve()),
    signIn: vi.fn((_url: string): Promise<string | undefined> => Promise.resolve(undefined)),
  });
  const browser = () => ({
    native: false,
    name: 'web' as const,
    signIn: vi.fn((_url: string): Promise<string | undefined> => Promise.resolve(undefined)),
  });
  const mobile = (): RemoteMobileConnection => ({
    mode: 'mobile',
    origin: cloud,
    session: { token, expiresAt: Date.now() + 3_600_000 },
  });
  const open = (
    platform: Partial<CloudPlatform>,
  ): { access: RemoteAccessStoreType; store: AccountDeletionStoreType } => {
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useValue: platform }] });
    return { access: TestBed.inject(RemoteAccessStore), store: TestBed.inject(AccountDeletionStore) };
  };
  const signedInBrowser = async (platform = browser()) => {
    answer('GET', '/api/remote/auth/session', () =>
      Response.json({ signInEnabled: true, signInOrigin: cloud, expiresAt: Date.now() + 3_600_000 }),
    );
    const opened = open(platform);
    await opened.access.restore();
    return { ...opened, platform };
  };
  const signedInPhone = (platform = phone()) => {
    const opened = open(platform);
    opened.access.activate(mobile());
    return { ...opened, platform };
  };

  beforeEach(() => {
    calls.length = 0;
    answers.clear();
    localStorage.clear();
    sessionStorage.clear();
    answer('GET', deletion, () => Response.json(plan()));
    answer('POST', deletion, () => Response.json({ identity: 'deleted' }));
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), window.location.origin);
      const method = init.method ?? 'GET';
      calls.push({
        method,
        path: url.pathname,
        search: url.search,
        authorization: new Headers(init.headers).get('Authorization'),
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve().then(
        answers.get(`${method} ${url.pathname}`) ?? (() => new Response(null, { status: 204 })),
      );
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    CloudHttp.setMobileSession();
    vi.unstubAllGlobals();
  });

  it('reads what deleting the account removes before anything is deleted', async () => {
    const { store } = await signedInBrowser();

    await store.open();

    expect(store.plan()).toEqual(plan());
    expect(store.loading()).toBe(false);
    expect(sent('POST', deletion)).toHaveLength(0);
  });

  it('says why the plan could not be read and keeps the dialog shut', async () => {
    answer('GET', deletion, () => new Response(null, { status: 503 }));
    const { store } = await signedInBrowser();

    await expect(store.open()).rejects.toMatchObject({
      detail: { key: 'cloud.access.account.delete.previewFailed' },
    });
    expect(store.plan()).toBeNull();
    expect(store.loading()).toBe(false);
  });

  it('asks the relay nothing until the typed email is the account’s', async () => {
    const { store } = await signedInBrowser();
    await store.open();

    await expect(store.confirm('bob@example.com')).rejects.toMatchObject({
      detail: { key: 'cloud.access.account.delete.emailMismatch' },
    });
    expect(sent('POST', deletion)).toHaveLength(0);
    expect(store.plan()).toEqual(plan());
  });

  it('deletes with the typed email and the teams the person saw, then leaves no trace in the browser', async () => {
    const { access, store } = await signedInBrowser();
    const departed = vi.fn(() => Promise.resolve());
    access.beforeSignOut(departed);
    localStorage.setItem('pi-kit.direct.origin', 'https://studio.tail1234.ts.net');
    sessionStorage.setItem('pi-kit.cloud.invitation', 'A'.repeat(43));
    await store.open();

    await store.confirm('  alice@example.com ');

    expect(sent('POST', deletion).map(({ body }) => body)).toEqual([{ email: 'alice@example.com', teams: [studio] }]);
    expect(departed).toHaveBeenCalledOnce();
    expect(access.connection()).toBeNull();
    expect(access.accountDeleted()).toBe('deleted');
    expect(access.expired()).toBe(false);
    expect(store.plan()).toBeNull();
    expect(localStorage.getItem('pi-kit.direct.origin')).toBeNull();
    expect(sessionStorage.getItem('pi-kit.cloud.invitation')).toBeNull();
    expect(sent('POST', '/api/remote/auth/logout')).toHaveLength(0);
  });

  it('removes the saved session and the saved Cloud address from the phone', async () => {
    answer('POST', deletion, () => Response.json({ identity: 'kept' }));
    const { access, store, platform } = signedInPhone();
    localStorage.setItem('pi-kit.cloud.origin', cloud);
    await store.open();

    await store.confirm('alice@example.com');

    expect(sent('POST', deletion)[0].authorization).toBe('Bearer ' + token);
    expect(platform.clearSession).toHaveBeenCalledOnce();
    expect(localStorage.getItem('pi-kit.cloud.origin')).toBeNull();
    expect(access.connection()).toBeNull();
    expect(access.accountDeleted()).toBe('kept');
  });

  it('forgets that an account was deleted once someone signs in', async () => {
    const { access, store } = signedInPhone();
    await store.open();
    await store.confirm('alice@example.com');

    access.activate(mobile());

    expect(access.accountDeleted()).toBeNull();
  });

  it('keeps the account and the plan when the relay refuses', async () => {
    answer('POST', deletion, () => refuse(403, 'identity.deletion-confirmation-invalid'));
    const { access, store } = await signedInBrowser();
    await store.open();

    await expect(store.confirm('alice@example.com')).rejects.toMatchObject({
      detail: { key: 'cloud.errors.identity.deletion-confirmation-invalid' },
    });
    expect(access.connection()).not.toBeNull();
    expect(access.accountDeleted()).toBeNull();
    expect(store.plan()).toEqual(plan());
    expect(store.deleting()).toBe(false);
  });

  it('reads the plan again when the teams changed since it was shown', async () => {
    answer('POST', deletion, () => refuse(409, 'identity.deletion-changed'));
    const { store } = await signedInBrowser();
    await store.open();
    const next = plan({
      teams: [
        { id: studio, name: 'Studio', otherMembers: 2, computers: 1 },
        { id: lab, name: 'Lab', otherMembers: 0, computers: 0 },
      ],
    });
    answer('GET', deletion, () => Response.json(next));

    await expect(store.confirm('alice@example.com')).rejects.toMatchObject({
      detail: { key: 'cloud.errors.identity.deletion-changed' },
    });
    expect(store.plan()).toEqual(next);
  });

  it('asks for a new sign-in when the relay wants a recent one', async () => {
    answer('POST', deletion, () => refuse(403, 'identity.recent-sign-in-required'));
    const { store } = await signedInBrowser();
    await store.open();

    await expect(store.confirm('alice@example.com')).rejects.toMatchObject({
      detail: { key: 'cloud.errors.identity.recent-sign-in-required' },
    });
    expect(store.plan()?.signIn).toBe('required');
  });

  it('sends the browser through a fresh sign-in and remembers to come back', async () => {
    const { store, platform } = await signedInBrowser();
    await store.open();

    await store.signInAgain();

    expect(platform.signIn).toHaveBeenCalledExactlyOnceWith(cloud + '/api/remote/auth/login?switch=1');
    expect(AccountDeletionIntent.take()).toBe(true);
    expect(AccountDeletionIntent.take()).toBe(false);
  });

  it('signs the phone in again, keeps the confirmation and reads the plan with the new session', async () => {
    const platform = phone();
    const renewed = 'mobile_' + 'n'.repeat(43);
    answer('GET', '/api/remote/auth/session', () =>
      Response.json({ signInEnabled: true, signInOrigin: cloud, expiresAt: null }),
    );
    answer('POST', '/api/remote/auth/mobile/exchange', () =>
      Response.json({ token: renewed, expiresAt: Date.now() + 3_600_000 }),
    );
    platform.signIn.mockImplementation((url: string) => {
      const state = new URL(url).searchParams.get('state') ?? '';
      return Promise.resolve(`${REMOTE_MOBILE_CALLBACK}?state=${state}&code=${'c'.repeat(43)}`);
    });
    const { access, store } = signedInPhone(platform);
    answer('GET', deletion, () => Response.json(plan({ signIn: 'required' })));
    await store.open();
    answer('GET', deletion, () => Response.json(plan()));

    await store.signInAgain();

    expect(new URL(platform.signIn.mock.calls[0][0]).searchParams.get('switch')).toBe('1');
    expect(access.connection()).toMatchObject({ mode: 'mobile', session: { token: renewed } });
    expect(sent('POST', '/api/remote/auth/mobile/logout').map(({ authorization }) => authorization)).toEqual([
      'Bearer ' + token,
    ]);
    expect(sent('GET', deletion).at(-1)?.authorization).toBe('Bearer ' + renewed);
    expect(store.plan()?.signIn).toBe('recent');
    expect(AccountDeletionIntent.take()).toBe(true);
  });

  it('drops the wish to come back when the phone’s sign-in is abandoned', async () => {
    answer('GET', '/api/remote/auth/session', () =>
      Response.json({ signInEnabled: true, signInOrigin: cloud, expiresAt: null }),
    );
    const { access, store } = signedInPhone();
    const before = access.connection();
    await store.open();

    await store.signInAgain();

    expect(access.connection()).toBe(before);
    expect(AccountDeletionIntent.take()).toBe(false);
  });

  it('asks the Cloud the phone is signed in to for its privacy policy, once', async () => {
    answer('GET', '/api/remote/auth/session', () =>
      Response.json({
        signInEnabled: true,
        signInOrigin: cloud,
        privacyUrl: 'https://example.com/privacy',
        expiresAt: null,
      }),
    );
    const { access } = signedInPhone();

    await access.describe();
    await access.describe();

    expect(access.privacyUrl()).toBe('https://example.com/privacy');
    expect(sent('GET', '/api/remote/auth/session')).toHaveLength(1);
  });

  it('shuts the confirmation when the session ends', async () => {
    const { access, store } = signedInPhone();
    await store.open();

    access.terminate(true);
    TestBed.tick();

    expect(store.plan()).toBeNull();
  });
});
