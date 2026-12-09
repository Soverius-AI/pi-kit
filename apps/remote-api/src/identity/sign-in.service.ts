import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RemoteSession } from '@pi-kit/remote-protocol';
import { CloudConfig } from '../app/cloud-config';
import { CloudProblem } from '../app/cloud-problem';
import { RemoteAccessService } from './access.service';
import { MobileSignInService } from './mobile-sign-in.service';
import { CloudEmailSignInError, RemoteOidcService, type MobileLogin } from './oidc.service';

export type SignInStart = { redirect: string; login?: { id: string; maxAge: number } };
export type SignInResult = { redirect: string; keepLogin?: true; session?: { token: string; maxAge: number } };

@Injectable()
export class SignInService {
  private readonly logger = new Logger(SignInService.name);

  constructor(
    @Inject(RemoteOidcService) private readonly oidc: RemoteOidcService,
    @Inject(RemoteAccessService) private readonly access: RemoteAccessService,
    @Inject(MobileSignInService) private readonly mobile: MobileSignInService,
    @Inject(CloudConfig) private readonly config: CloudConfig,
  ) {}

  get registrationEnabled(): boolean {
    return this.oidc.registrationEnabled;
  }

  status(browserSession: string | undefined) {
    return {
      signInEnabled: !!this.oidc.publicOrigin,
      signInOrigin: this.oidc.publicOrigin,
      registrationEnabled: this.oidc.registrationEnabled,
      accountSecurityUrl: this.oidc.accountSecurityUrl,
      privacyUrl: this.config.privacyUrl,
      expiresAt: this.access.session(undefined, browserSession)?.expiresAt ?? null,
    };
  }

  requireEnabled(): void {
    if (!this.oidc.publicOrigin) throw CloudProblem.notFound('identity.sign-in-disabled');
  }

  pair(code: string): RemoteSession {
    const session = this.access.redeem(code);
    if (!session)
      throw CloudProblem.unauthorized('identity.pairing-code-invalid', 'The pairing code is invalid or expired.');
    return session;
  }

  async begin(
    previous: string | undefined,
    client: string,
    prompt: 'login' | 'create' | undefined,
    mobile?: MobileLogin,
  ): Promise<SignInStart> {
    try {
      const flow = await this.oidc.begin(previous, client, prompt, mobile);
      if (flow) return { redirect: flow.url, login: { id: flow.id, maxAge: flow.maxAge } };
    } catch (error) {
      this.logger.warn(`Sign-in could not start (${SignInService.kind(error)}).`);
    }
    return { redirect: mobile ? this.mobile.redirect(mobile, { error: 'unavailable' }) : '/?signIn=unavailable' };
  }

  async complete(input: {
    login: string | undefined;
    browserSession: string | undefined;
    state: unknown;
    query: string;
  }): Promise<SignInResult> {
    const mobile = this.oidc.mobileLogin(input.login, input.state);
    const returnState = this.oidc.mobileReturnState(input.state);
    if (!mobile && returnState)
      return { redirect: this.mobile.redirect({ state: returnState }, { error: 'expired' }), keepLogin: true };
    const refused = (reason: string) =>
      mobile ? this.mobile.redirect(mobile, { error: reason }) : `/?signIn=${reason}`;
    try {
      const result = await this.oidc.complete(input.login, input.query);
      if (mobile)
        return {
          redirect: result
            ? this.mobile.authorize(mobile, result.principal, result.authenticatedAt)
            : refused('denied'),
        };
      if (result) {
        await this.access.revokeBrowserSession(input.browserSession);
        const session = await this.access.issueBrowserSession(
          result.principal,
          result.idTokenHint,
          result.authenticatedAt,
        );
        if (session)
          return { redirect: '/', session: { token: session.token, maxAge: session.expiresAt - Date.now() } };
      }
    } catch (error) {
      if (error instanceof CloudEmailSignInError) return { redirect: refused(error.reason) };
      this.logger.warn(`Sign-in was refused after a failure (${SignInService.kind(error)}).`);
    }
    return { redirect: refused('denied') };
  }

  async exchangeMobile(code: string, state: string, verifier: string) {
    const session = await this.mobile.exchange(code, state, verifier);
    if (!session)
      throw CloudProblem.unauthorized('identity.mobile-sign-in-expired', 'The mobile sign-in expired. Sign in again.');
    return session;
  }

  async renewMobile(authorization: string | undefined) {
    const renewal = await this.access.renewMobileSession(authorization);
    if (!renewal)
      throw CloudProblem.unauthorized('identity.mobile-session-expired', 'The mobile session expired. Sign in again.');
    return renewal;
  }

  async signOutMobile(authorization: string | undefined): Promise<void> {
    try {
      await this.access.revokeMobileSession(authorization);
    } catch (error) {
      throw this.incomplete(error);
    }
  }

  async signOut(origin: string | undefined, login: string | undefined, browserSession: string | undefined) {
    if (!origin || origin !== this.oidc.publicOrigin) throw CloudProblem.forbidden('identity.origin-mismatch');
    this.oidc.cancelLogin(login);
    let idTokenHint: string | undefined;
    try {
      idTokenHint = await this.access.revokeBrowserSession(browserSession);
    } catch (error) {
      throw this.incomplete(error);
    }
    await this.oidc.endSession(idTokenHint);
  }

  private incomplete(error: unknown) {
    this.logger.warn(`Sign-out could not remove the session record (${SignInService.kind(error)}).`);
    return CloudProblem.unavailable('identity.sign-out-incomplete', 'Sign-out did not finish. Try again.');
  }

  private static kind(error: unknown): string {
    return error instanceof Error ? error.name : 'unknown';
  }
}
