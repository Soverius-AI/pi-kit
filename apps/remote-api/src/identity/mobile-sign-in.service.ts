import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { REMOTE_MOBILE_CALLBACK } from '@pi-kit/remote-protocol';
import { RemoteAccessService } from './access.service';
import type { BrowserPrincipal } from './browser-session.store';
import type { MobileLogin } from './oidc.service';
import { Digest } from '../app/digest';

const HANDOFF_TTL = 60_000;
const HANDOFF_LIMIT = 512;

type Handoff = MobileLogin & { principal: BrowserPrincipal; authenticatedAt?: number; expiresAt: number };

@Injectable()
export class MobileSignInService {
  private readonly codes = new Map<string, Handoff>();

  constructor(@Inject(RemoteAccessService) private readonly access: RemoteAccessService) {}

  redirect(login: Pick<MobileLogin, 'state'>, result: { code: string } | { error: string }): string {
    const url = new URL(REMOTE_MOBILE_CALLBACK);
    url.search = new URLSearchParams({ state: login.state, ...result }).toString();
    return url.href;
  }

  authorize(login: MobileLogin, principal: BrowserPrincipal, authenticatedAt?: number): string {
    if (!principal.canAccessTeams) return this.redirect(login, { error: 'denied' });
    const now = Date.now();
    for (const [key, pending] of this.codes) {
      if (pending.expiresAt <= now) this.codes.delete(key);
    }
    if (this.codes.size >= HANDOFF_LIMIT) return this.redirect(login, { error: 'unavailable' });

    const code = randomBytes(32).toString('base64url');
    this.codes.set(Digest.sha256(code), { ...login, principal, authenticatedAt, expiresAt: now + HANDOFF_TTL });
    return this.redirect(login, { code });
  }

  exchange(code: string, state: string, verifier: string) {
    const key = Digest.sha256(code);
    const handoff = this.codes.get(key);
    if (!handoff || handoff.expiresAt <= Date.now() || handoff.state !== state) return;
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (challenge !== handoff.challenge) return;
    this.codes.delete(key);
    return this.access.issueMobileSession(handoff.principal, handoff.authenticatedAt);
  }
}
