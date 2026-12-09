import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import type { RemoteAccessService } from './access.service';
import { KeycloakAccounts } from './keycloak-accounts';
import type { MobileSignInService } from './mobile-sign-in.service';
import type { RemoteOidcService } from './oidc.service';
import { SignInService } from './sign-in.service';

type Answer = { status: number; body?: string } | 'unreachable';
type Call = { method: string; url: string; authorization: string; ca: string | undefined };

const admin = vi.hoisted(() => ({ calls: [] as Call[], answers: [] as Answer[] }));

vi.mock('node:https', () => ({
  request: (
    url: URL,
    options: { method: string; ca?: string; headers: Record<string, string> },
    respond: (response: EventEmitter & { statusCode: number }) => void,
  ) => {
    const call = new EventEmitter();
    admin.calls.push({
      method: options.method,
      url: url.href,
      authorization: options.headers['Authorization'],
      ca: options.ca,
    });
    return Object.assign(call, {
      destroy: () => undefined,
      end: () => {
        const answer = admin.answers.shift() ?? 'unreachable';
        if (answer === 'unreachable') return void call.emit('error', new Error('connect ECONNREFUSED'));
        const response = Object.assign(new EventEmitter(), { statusCode: answer.status });
        respond(response);
        if (answer.body) response.emit('data', Buffer.from(answer.body));
        response.emit('end');
      },
    });
  },
}));

class Realm {
  static readonly settings = {
    PI_KIT_REMOTE_DATABASE_URL: 'postgres://db.example.test/remote',
    PI_KIT_REMOTE_OIDC_ISSUER: 'https://sso.example.test/auth/realms/pi-kit',
    PI_KIT_REMOTE_PUBLIC_URL: 'https://cloud.example.test',
    PI_KIT_REMOTE_OIDC_CLIENT_ID: 'pi-kit-remote',
    PI_KIT_REMOTE_OIDC_CLIENT_SECRET: 'secret',
    PI_KIT_REMOTE_OIDC_ADMIN_URL: 'https://identity.internal:8443/auth/admin/realms/pi-kit',
  };

  readonly serviceToken = vi.fn(async () => 'service-token');
  readonly accounts: KeycloakAccounts;

  constructor(settings: Record<string, string> = Realm.settings) {
    admin.calls.length = 0;
    admin.answers.length = 0;
    this.accounts = new KeycloakAccounts(
      { serviceToken: this.serviceToken } as unknown as RemoteOidcService,
      new CloudConfig(settings),
    );
  }

  static user(id: string, manage: boolean): Answer {
    return { status: 200, body: JSON.stringify({ id, username: 'ada', access: { view: true, manage } }) };
  }
}

describe('Keycloak sign-in accounts', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks the realm whether it may delete this user, with the service account of the relay', async () => {
    const realm = new Realm();
    expect(realm.accounts.configured).toBe(true);
    admin.answers.push(Realm.user('8a1f/../x', true));
    expect(await realm.accounts.deletes('8a1f/../x')).toBe(true);
    expect(admin.calls).toEqual([
      {
        method: 'GET',
        url: 'https://identity.internal:8443/auth/admin/realms/pi-kit/users/8a1f%2F..%2Fx',
        authorization: 'Bearer service-token',
        ca: undefined,
      },
    ]);
  });

  it.each([
    ['may only view the user', Realm.user('ada', false)],
    ['is refused', { status: 403, body: '{"error":"HTTP 403 Forbidden"}' }],
    ['is shown another user', Realm.user('someone-else', true)],
    ['reaches something that is not the admin API', { status: 200, body: '<!doctype html>' }],
    ['does not know the user', { status: 404, body: '{"error":"User not found"}' }],
    ['cannot reach the realm', 'unreachable' as const],
  ])('says the sign-in account stays when the service account %s', async (_name, answer) => {
    const realm = new Realm();
    admin.answers.push(answer);
    expect(await realm.accounts.deletes('ada')).toBe(false);
  });

  it('deletes a user and treats a user the realm no longer knows as deleted', async () => {
    const realm = new Realm();
    admin.answers.push({ status: 204 }, { status: 404, body: '{"error":"User not found"}' });
    expect(await realm.accounts.delete('ada')).toBe(true);
    expect(await realm.accounts.delete('ada')).toBe(true);
    expect(admin.calls.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual([
      'DELETE /auth/admin/realms/pi-kit/users/ada',
      'DELETE /auth/admin/realms/pi-kit/users/ada',
    ]);
    expect(realm.serviceToken).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a refusal', { status: 403, body: '{"error":"HTTP 403 Forbidden"}' }],
    ['a page that is not the admin API', { status: 404, body: '<!doctype html><title>Not found</title>' }],
    ['an empty 404', { status: 404 }],
    ['a server error', { status: 500 }],
    ['no answer', 'unreachable' as const],
  ])('does not count %s as a deletion', async (_name, answer) => {
    const realm = new Realm();
    admin.answers.push(answer);
    expect(await realm.accounts.delete('ada')).toBe(false);
  });

  it('fetches a token for every call, and reports a failed sign-in as not deleted', async () => {
    const realm = new Realm();
    admin.answers.push({ status: 401 }, { status: 204 });
    expect(await realm.accounts.delete('ada')).toBe(false);
    expect(await realm.accounts.delete('ada')).toBe(true);
    expect(realm.serviceToken).toHaveBeenCalledTimes(2);
    const offline = new Realm();
    offline.serviceToken.mockRejectedValueOnce(new Error('offline'));
    expect(await offline.accounts.deletes('ada')).toBe(false);
    expect(admin.calls).toEqual([]);
  });

  it('deletes nothing and asks nobody when no admin address is configured', async () => {
    const { PI_KIT_REMOTE_OIDC_ADMIN_URL: _off, ...settings } = Realm.settings;
    const realm = new Realm(settings);
    expect(realm.accounts.configured).toBe(false);
    expect(await realm.accounts.deletes('ada')).toBe(false);
    expect(await realm.accounts.delete('ada')).toBe(false);
    expect(realm.serviceToken).not.toHaveBeenCalled();
    expect(admin.calls).toEqual([]);
  });

  it('is refused by the configuration unless it names the admin address of a realm next to a team database', () => {
    const wrong = {
      ...Realm.settings,
      PI_KIT_REMOTE_OIDC_ADMIN_URL: 'https://identity.internal:8443/auth/realms/pi-kit',
    };
    expect(() => new CloudConfig(wrong).oidc).toThrow(/must be the admin address of the issuer's Keycloak realm/);
    const other = {
      ...Realm.settings,
      PI_KIT_REMOTE_OIDC_ADMIN_URL: 'https://identity.internal:8443/auth/admin/realms/master',
    };
    expect(() => new CloudConfig(other).oidc).toThrow(/must be the admin address of the issuer's Keycloak realm/);
    const plain = { ...Realm.settings, PI_KIT_REMOTE_OIDC_ADMIN_URL: 'http://identity.internal/admin/realms/pi-kit' };
    expect(() => new CloudConfig(plain).oidc).toThrow('PI_KIT_REMOTE_OIDC_ADMIN_URL must be an HTTPS URL.');
    const { PI_KIT_REMOTE_DATABASE_URL: _none, ...unmanaged } = {
      ...Realm.settings,
      PI_KIT_REMOTE_OIDC_VIEWER_SUBJECTS: 'viewer',
    };
    expect(() => new CloudConfig(unmanaged).oidc).toThrow(/needs a team database/);
  });
});

describe('the privacy address', () => {
  it('reaches the client with the sign-in status, before anyone signs in', () => {
    const status = (settings: Record<string, string>) =>
      new SignInService(
        { publicOrigin: 'https://cloud.example.test', registrationEnabled: true } as RemoteOidcService,
        { session: () => undefined } as unknown as RemoteAccessService,
        {} as MobileSignInService,
        new CloudConfig(settings),
      ).status(undefined);
    expect(status({ PI_KIT_REMOTE_PRIVACY_URL: 'https://example.test/privacy' })).toMatchObject({
      signInEnabled: true,
      privacyUrl: 'https://example.test/privacy',
      expiresAt: null,
    });
    expect(status({}).privacyUrl).toBeUndefined();
  });

  it('is an https address or absent', () => {
    expect(new CloudConfig({}).privacyUrl).toBeUndefined();
    expect(new CloudConfig({ PI_KIT_REMOTE_PRIVACY_URL: 'https://example.test/privacy' }).privacyUrl).toBe(
      'https://example.test/privacy',
    );
    expect(() => new CloudConfig({ PI_KIT_REMOTE_PRIVACY_URL: 'http://example.test/privacy' }).privacyUrl).toThrow(
      'PI_KIT_REMOTE_PRIVACY_URL must be an HTTPS URL.',
    );
  });
});
