import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import type { AccountDeletionsRepository } from './account-deletions.repository';
import type { CloudAccountsService } from './cloud-accounts.service';
import { CloudEmailSignInError, RemoteOidcService } from './oidc.service';

const provider = vi.hoisted(() => ({
  claims: {} as Record<string, unknown>,
  authorizationCodeGrant: vi.fn(),
  clientCredentialsGrant: vi.fn(),
}));

vi.mock('openid-client', async (original) => ({
  ...(await original<typeof import('openid-client')>()),
  discovery: vi.fn(async () => ({})),
  buildAuthorizationUrl: (_configuration: unknown, parameters: Record<string, string>) =>
    new URL(`https://sso.example.test/realms/pi-kit/auth?${new URLSearchParams(parameters).toString()}`),
  authorizationCodeGrant: provider.authorizationCodeGrant,
  clientCredentialsGrant: provider.clientCredentialsGrant,
}));

class SignIn {
  readonly bind = vi.fn(async () => true);
  readonly awaited = vi.fn(async () => false);
  readonly oidc = new RemoteOidcService(
    { bind: this.bind } as unknown as CloudAccountsService,
    { awaited: this.awaited } as unknown as AccountDeletionsRepository,
    new CloudConfig({
      PI_KIT_REMOTE_DATABASE_URL: 'postgres://db.example.test/remote',
      PI_KIT_REMOTE_OIDC_ISSUER: 'https://sso.example.test/realms/pi-kit',
      PI_KIT_REMOTE_PUBLIC_URL: 'https://cloud.example.test',
      PI_KIT_REMOTE_OIDC_CLIENT_ID: 'pi-kit-remote',
      PI_KIT_REMOTE_OIDC_CLIENT_SECRET: 'secret',
    }),
  );

  async through(prompt?: 'login') {
    const login = await this.oidc.begin(undefined, 'client', prompt);
    if (!login) throw new Error('sign-in is not configured');
    return { request: new URL(login.url).searchParams, result: await this.oidc.complete(login.id, 'code=granted') };
  }
}

describe('completing a sign-in', () => {
  beforeEach(() => {
    provider.claims = { sub: 'ada', email: 'ada@example.test', email_verified: true, name: 'Ada' };
    provider.authorizationCodeGrant.mockImplementation(async () => ({
      claims: () => provider.claims,
      id_token: 'id-token',
    }));
  });

  it('takes the time of the sign-in from the identity provider', async () => {
    provider.claims['auth_time'] = 1_900_000_000;
    const { request, result } = await new SignIn().through();
    expect(result).toMatchObject({
      principal: { subject: 'ada', verifiedEmail: 'ada@example.test', canAccessTeams: true },
      authenticatedAt: 1_900_000_000_000,
    });
    expect(request.has('prompt')).toBe(false);
    expect(request.has('max_age')).toBe(false);
  });

  it('counts a provider that does not say when only for a login the relay forced', async () => {
    expect((await new SignIn().through()).result?.authenticatedAt).toBeUndefined();
    const before = Date.now();
    const { request, result } = await new SignIn().through('login');
    expect(request.get('prompt')).toBe('login');
    expect(request.get('max_age')).toBe('0');
    expect(result?.authenticatedAt).toBeGreaterThanOrEqual(before);
    expect(result?.authenticatedAt).toBeLessThanOrEqual(Date.now());
  });

  it('refuses the sign-in of an account whose deletion is not finished and creates nothing for it', async () => {
    const signIn = new SignIn();
    signIn.awaited.mockResolvedValue(true);
    const refusal = await signIn.through().catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(CloudEmailSignInError);
    expect(refusal).toMatchObject({ reason: 'account-deleted' });
    expect(signIn.awaited).toHaveBeenCalledWith('ada');
    expect(signIn.bind).not.toHaveBeenCalled();
  });
});

describe('the service account of the relay', () => {
  it('signs in with the client credentials for every admin call and keeps no token', async () => {
    provider.clientCredentialsGrant
      .mockResolvedValueOnce({ access_token: 'first' })
      .mockResolvedValueOnce({ access_token: 'second' });
    const { oidc } = new SignIn();
    expect(await oidc.serviceToken()).toBe('first');
    expect(await oidc.serviceToken()).toBe('second');
  });
});
