import { Inject, Injectable } from '@nestjs/common';
import { CloudProblem } from '../app/cloud-problem';
import { CloudDatabase } from '../database/cloud-database';
import { RemoteAccessService, type AccessSession } from './access.service';
import { BrowserCookies } from './browser-session';
import type { CloudCredentials } from './cloud-credentials';
import { RemoteOidcService } from './oidc.service';

@Injectable()
export class RemotePrincipalService {
  constructor(
    @Inject(RemoteAccessService) private readonly access: RemoteAccessService,
    @Inject(RemoteOidcService) private readonly oidc: RemoteOidcService,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  get teamsEnabled(): boolean {
    return this.database.enabled;
  }

  get publicOrigin(): string | undefined {
    return this.oidc.publicOrigin;
  }

  account(auth: CloudCredentials, write = false) {
    const principal = this.accountPrincipal(auth, write);
    if (!principal.canAccessTeams) throw CloudProblem.notFound('identity.teams-unavailable');
    return principal;
  }

  signedIn(auth: CloudCredentials, write = false) {
    const session = this.accountSession(auth, write);
    const principal = session.principal;
    if (!principal?.canAccessTeams || !principal.verifiedEmail)
      throw CloudProblem.notFound('identity.teams-unavailable');
    return { subject: principal.subject, email: principal.verifiedEmail, authenticatedAt: session.authenticatedAt };
  }

  teamCreator(auth: CloudCredentials) {
    const principal = this.account(auth, true);
    if (!principal.canCreateTeam)
      throw CloudProblem.forbidden(
        'team.create-not-allowed',
        'Your account does not have permission to create a team.',
      );
    return principal;
  }

  invitationRecipient(auth: CloudCredentials) {
    const principal = this.accountPrincipal(auth, true);
    if (!principal.canAccessTeams)
      throw CloudProblem.forbidden(
        'invitation.account-required',
        'Sign in with the organization account that received this invitation.',
      );
    return principal;
  }

  requirePublicOrigin(): string {
    const origin = this.oidc.publicOrigin;
    if (!origin) throw CloudProblem.notFound('identity.sign-in-disabled');
    return origin;
  }

  requireSession(authorization: string | undefined, cookies: string | undefined): AccessSession {
    const session = this.access.session(authorization, BrowserCookies.read(cookies, BrowserCookies.SESSION));
    if (!session) throw CloudProblem.unauthorized('identity.session-required');
    return session;
  }

  checkWriteOrigin(session: Pick<AccessSession, 'mode'>, origin: string | undefined): void {
    if (session.mode === 'browser' && (!origin || origin !== this.oidc.publicOrigin))
      throw CloudProblem.forbidden('identity.origin-mismatch');
  }

  private accountPrincipal(auth: CloudCredentials, write: boolean) {
    const { principal } = this.accountSession(auth, write);
    if (!principal) throw CloudProblem.unauthorized('identity.account-required');
    return principal;
  }

  private accountSession(auth: CloudCredentials, write: boolean): AccessSession {
    if (!this.database.enabled) throw CloudProblem.notFound('identity.teams-unavailable');
    const session = this.requireSession(auth.authorization, auth.cookies);
    if (!session.principal) throw CloudProblem.unauthorized('identity.account-required');
    if (write) this.checkWriteOrigin(session, auth.origin);
    return session;
  }
}
