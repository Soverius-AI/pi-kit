import { Inject, Injectable, Logger } from '@nestjs/common';
import { RemoteVerifiedEmailSchema } from '@pi-kit/remote-protocol';
import * as oidc from 'openid-client';
import { CloudConfig, type OidcSettings } from '../app/cloud-config';
import { AccountDeletionsRepository } from './account-deletions.repository';
import type { BrowserPrincipal } from './browser-session.store';
import { CloudAccountsService } from './cloud-accounts.service';
import { type AccessSession } from './access.service';
import { Digest } from '../app/digest';

const LOGIN_TTL = 5 * 60_000;
const REGISTRATION_TTL = 30 * 60_000;
const LOGIN_LIMIT = 512;
const LOGIN_LIMIT_PER_CLIENT = 16;
const MOBILE_STATE = /^mobile\.([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/;

export type MobileLogin = { state: string; challenge: string };

interface Login {
  state: string;
  nonce: string;
  verifier: string;
  client: string;
  mobile?: MobileLogin;
  forced: boolean;
  expiresAt: number;
}

export class CloudEmailSignInError extends Error {
  constructor(readonly reason: 'email-required' | 'email-in-use' | 'account-deleted') {
    super(reason);
  }
}

@Injectable()
export class RemoteOidcService {
  private readonly config: OidcSettings | undefined;
  private readonly logger = new Logger(RemoteOidcService.name);
  private readonly logins = new Map<string, Login>();
  private discovery?: Promise<oidc.Configuration>;

  constructor(
    @Inject(CloudAccountsService) private readonly accounts: CloudAccountsService,
    @Inject(AccountDeletionsRepository) private readonly deletions: AccountDeletionsRepository,
    @Inject(CloudConfig) config: CloudConfig,
  ) {
    this.config = config.oidc;
  }

  get publicOrigin(): string | undefined {
    return this.config?.publicOrigin;
  }

  get registrationEnabled(): boolean {
    return this.config?.registrationEnabled ?? false;
  }

  get accountSecurityUrl(): string | undefined {
    return this.config?.accountSecurityUrl;
  }

  private provider(config: OidcSettings): Promise<oidc.Configuration> {
    this.discovery ??= oidc
      .discovery(config.issuer, config.clientId, config.secret, oidc.ClientSecretBasic(config.secret), {
        execute: [oidc.enableNonRepudiationChecks],
        timeout: 5,
      })
      .catch((error: unknown) => {
        this.discovery = undefined;
        throw error;
      });
    return this.discovery;
  }

  async begin(
    previous: string | undefined,
    client: string,
    prompt?: 'login' | 'create',
    mobile?: MobileLogin,
  ): Promise<{ id: string; url: string; maxAge: number } | undefined> {
    const config = this.config;
    if (!config) return;
    this.cancelLogin(previous);
    const now = Date.now();
    for (const [key, login] of this.logins) {
      if (login.expiresAt <= now) this.logins.delete(key);
    }
    const provider = await this.provider(config);
    const id = oidc.randomState();
    const randomState = oidc.randomState();
    const state = mobile ? `mobile.${mobile.state}.${randomState}` : randomState;
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    if (
      this.logins.size >= LOGIN_LIMIT ||
      [...this.logins.values()].filter((login) => login.client === client).length >= LOGIN_LIMIT_PER_CLIENT
    ) {
      throw new Error('Too many pending browser logins.');
    }
    const maxAge = prompt === 'create' ? REGISTRATION_TTL : LOGIN_TTL;
    const forced = prompt === 'login';
    this.logins.set(Digest.sha256(id), {
      state,
      nonce,
      verifier,
      client,
      mobile,
      forced,
      expiresAt: Date.now() + maxAge,
    });
    const url = oidc.buildAuthorizationUrl(provider, {
      redirect_uri: config.callback.href,
      scope: config.managed ? 'openid email profile' : 'openid',
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      ...(prompt ? { prompt } : {}),
      ...(forced ? { max_age: '0' } : {}),
    });
    return { id, url: url.href, maxAge };
  }

  restore(principal: NonNullable<AccessSession['principal']>): AccessSession['principal'] {
    const config = this.config;
    if (!config) return undefined;
    const personal = principal.personal && config.subjects.has(principal.subject);
    const canAccessTeams = principal.canAccessTeams && config.managed && !!principal.verifiedEmail;
    if (!personal && !canAccessTeams) return undefined;
    const { verifiedEmail } = principal;
    return {
      subject: principal.subject,
      ...(verifiedEmail && canAccessTeams ? { verifiedEmail } : {}),
      personal,
      canAccessTeams,
      canCreateTeam: canAccessTeams && principal.canCreateTeam,
    };
  }

  mobileLogin(id: string | undefined, state: unknown): MobileLogin | undefined {
    const login = id && this.logins.get(Digest.sha256(id));
    return login && login.state === state && login.expiresAt > Date.now() ? login.mobile : undefined;
  }

  mobileReturnState(state: unknown): string | undefined {
    return typeof state === 'string' ? MOBILE_STATE.exec(state)?.[1] : undefined;
  }

  cancelLogin(id: string | undefined): void {
    if (id) this.logins.delete(Digest.sha256(id));
  }

  async endSession(idTokenHint: string | undefined): Promise<void> {
    const config = this.config;
    if (!config || !idTokenHint) return;
    try {
      const provider = await this.provider(config);
      const endpoint = oidc.buildEndSessionUrl(provider);
      const response = await fetch(endpoint, {
        method: 'POST',
        body: new URLSearchParams({ client_id: config.clientId, id_token_hint: idTokenHint }),
        redirect: 'manual',
        signal: AbortSignal.timeout(1500),
      });
      await response.body?.cancel();
    } catch (error) {
      this.logger.warn(
        `The identity provider session was not ended (${error instanceof Error ? error.name : 'unknown'}).`,
      );
    }
  }

  async serviceToken(): Promise<string | undefined> {
    const config = this.config;
    if (!config) return undefined;
    return (await oidc.clientCredentialsGrant(await this.provider(config))).access_token;
  }

  async complete(
    id: string | undefined,
    query: string,
  ): Promise<{ principal: BrowserPrincipal; idTokenHint?: string; authenticatedAt?: number } | undefined> {
    const config = this.config;
    if (!config || !id) return undefined;
    const key = Digest.sha256(id);
    const login = this.logins.get(key);
    this.logins.delete(key);
    if (!login || login.expiresAt <= Date.now()) return undefined;
    const url = new URL(config.callback);
    url.search = query;
    const provider = await this.provider(config);
    const tokens = await oidc.authorizationCodeGrant(provider, url, {
      expectedState: login.state,
      expectedNonce: login.nonce,
      pkceCodeVerifier: login.verifier,
    });
    const claims = tokens.claims();
    const subject = claims?.sub;
    if (!subject || subject.length > 255) return;
    const groups = Array.isArray(claims.groups) ? claims.groups : [];
    const personal = config.subjects.has(subject);
    const allowed = config.managed && (!config.requiredGroup || groups.includes(config.requiredGroup));
    if (!personal && !allowed) return undefined;
    if (allowed && (await this.deletions.awaited(subject))) throw new CloudEmailSignInError('account-deleted');
    const authenticated =
      typeof claims.auth_time === 'number' ? claims.auth_time * 1000 : login.forced ? Date.now() : undefined;
    const email =
      claims.email_verified === true && allowed ? RemoteVerifiedEmailSchema.safeParse(claims.email) : undefined;
    const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 120) || null : null;
    const canAccessTeams = !!email?.success && (await this.accounts.bind(subject, email.data, name));
    if (allowed && !canAccessTeams && !personal) {
      throw new CloudEmailSignInError(email?.success ? 'email-in-use' : 'email-required');
    }
    return {
      principal: {
        subject,
        ...(email?.success && canAccessTeams ? { verifiedEmail: email.data } : {}),
        personal,
        canAccessTeams,
        canCreateTeam: canAccessTeams && (!config.teamCreatorGroup || groups.includes(config.teamCreatorGroup)),
      },
      ...(login.mobile ? {} : { idTokenHint: tokens.id_token }),
      ...(authenticated ? { authenticatedAt: authenticated } : {}),
    };
  }
}
