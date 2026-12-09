import { Inject, Injectable } from '@nestjs/common';
import { CloudProblem } from '../app/cloud-problem';
import { TeamMembersService } from '../teams/team-members.service';
import { AuthorizedDispatch, type AuthorizedHost } from './authorized-dispatch.service';

export class GrantWatch {
  private readonly cleanups: (() => void)[] = [];
  private ended = false;

  constructor(private readonly revoked: () => void) {}

  get closed(): boolean {
    return this.ended;
  }

  onClose(cleanup: () => void): void {
    if (this.ended) cleanup();
    else this.cleanups.push(cleanup);
  }

  readonly close = (): void => {
    if (this.ended) return;
    this.ended = true;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  };

  readonly end = (): void => {
    if (this.ended) return;
    this.close();
    this.revoked();
  };
}

@Injectable()
export class LiveGrantWatch {
  constructor(
    @Inject(TeamMembersService) private readonly members: TeamMembersService,
    @Inject(AuthorizedDispatch) private readonly dispatch: AuthorizedDispatch,
  ) {}

  async open(authorized: AuthorizedHost, client: AbortSignal, revoked: () => void): Promise<GrantWatch | undefined> {
    if (client.aborted) return undefined;
    const { session, grant, subject } = authorized;
    const watch = new GrantWatch(revoked);
    if (grant)
      watch.onClose(
        this.members.subscribe((teamId, changed) => {
          if (teamId === grant.teamId && (!changed || changed === subject)) watch.end();
        }),
      );
    let expiry: ReturnType<typeof setTimeout>;
    const expire = () => {
      const remaining = session.expiresAt - Date.now();
      if (remaining <= 0) watch.end();
      else expiry = setTimeout(expire, remaining);
    };
    expiry = setTimeout(expire, Math.max(0, session.expiresAt - Date.now()));
    watch.onClose(() => clearTimeout(expiry));
    session.revoked.signal.addEventListener('abort', watch.end, { once: true });
    watch.onClose(() => session.revoked.signal.removeEventListener('abort', watch.end));
    client.addEventListener('abort', watch.close, { once: true });
    watch.onClose(() => client.removeEventListener('abort', watch.close));
    try {
      await this.dispatch.recheck(authorized);
      if (client.aborted) return undefined;
      if (watch.closed) throw CloudProblem.forbidden('thread.grant-changed');
      return watch;
    } catch (error) {
      watch.close();
      throw error;
    }
  }
}
