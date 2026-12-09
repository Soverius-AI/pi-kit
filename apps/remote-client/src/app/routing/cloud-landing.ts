import { Injectable, inject } from '@angular/core';
import { Router, type UrlTree } from '@angular/router';
import { AccountDeletionIntent, RemoteAccessStore } from '@pi-kit/remote-access/data';
import { CloudAccountStore, TeamInvitationStore } from '@pi-kit/remote-teams/data';
import { CloudRoutes } from '@pi-kit/remote-ui';

@Injectable({ providedIn: 'root' })
export class CloudLanding {
  private readonly router = inject(Router);
  private readonly access = inject(RemoteAccessStore);
  private readonly accounts = inject(CloudAccountStore);
  private readonly invitations = inject(TeamInvitationStore);

  entry(): UrlTree {
    return this.router.createUrlTree(['/', CloudRoutes.signIn]);
  }

  async home(): Promise<UrlTree> {
    const connection = this.access.connection();
    if (!connection) return this.entry();
    if (connection.mode === 'paired') return this.router.createUrlTree(CloudRoutes.toWorkspace());
    if (AccountDeletionIntent.take())
      return this.router.createUrlTree(CloudRoutes.toAccount(), { queryParams: CloudRoutes.accountDeletionQuery });
    if (this.invitations.token()) return this.router.createUrlTree(['/', CloudRoutes.invitation]);
    const account = await this.accounts.settle();
    if (!account?.teams.length) return this.router.createUrlTree(CloudRoutes.toWorkspace());
    if (connection.mode !== 'mobile') return this.router.createUrlTree(CloudRoutes.toFleet());
    return this.router.createUrlTree(CloudRoutes.toSessions(), {
      queryParams: account.teams.length === 1 ? { team: account.teams[0].id } : {},
    });
  }

  async team(team: string): Promise<UrlTree | null> {
    const account = await this.accounts.settle();
    if (account?.teams.some(({ id }) => id === team)) return null;
    if (!account && this.accounts.availability() === 'unavailable') return null;
    return this.router.createUrlTree(account?.teams.length ? CloudRoutes.toFleet() : CloudRoutes.toWorkspace());
  }
}
