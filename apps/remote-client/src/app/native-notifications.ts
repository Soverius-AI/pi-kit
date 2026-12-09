import { Injectable, Injector, effect, inject, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { RemoteAccessStore } from '@pi-kit/remote-access/data';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { CloudAccountStore, TeamInvitationStore } from '@pi-kit/remote-teams/data';
import { CloudNotices, CloudRoutes } from '@pi-kit/remote-ui';
import { WorkbenchReopen } from '@pi-kit/remote-workspace/data';

@Injectable({ providedIn: 'root' })
export class NativeNotifications {
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  private readonly platform = inject(CloudPlatform);
  private readonly access = inject(RemoteAccessStore);
  private readonly accounts = inject(CloudAccountStore);
  private readonly invitations = inject(TeamInvitationStore);
  private readonly reopen = inject(WorkbenchReopen);
  private readonly notices = inject(CloudNotices);

  start(): void {
    if (!this.platform.native) return;
    const loaded = Promise.all([import('@pi-kit/remote-notifications/data'), import('./native-workspace')]).then(
      ([{ MobileNotifications }, { RemoteWorkspaceStore }]) => {
        const notifications = this.injector.get(MobileNotifications);
        const workspace = this.injector.get(RemoteWorkspaceStore);
        notifications.connect(this.injector, {
          connection: this.access.connection,
          cloud: this.accounts.account,
          overview: workspace.overview,
          stale: this.accounts.stale,
          blocked: () => this.access.restoring() || !!this.invitations.token(),
          openTeam: (team, host, thread) => this.open(CloudRoutes.toWorkspace({ team, host, thread })),
          openPersonal: (thread) => void this.open(CloudRoutes.toWorkspace({ thread })),
          unavailable: () => this.notices.show({ key: 'cloud.notifications.unavailable' }),
        });
        return notifications;
      },
    );
    void loaded.catch(() => undefined);
    this.access.beforeSignOut(() => loaded.then((notifications) => notifications.disconnect()));
    effect(
      () => {
        if (this.access.signingOut() || !this.access.connection()) return;
        untracked(() => void loaded.then((notifications) => notifications.resume()).catch(() => undefined));
      },
      { injector: this.injector },
    );
  }

  private async open(commands: string[]): Promise<boolean> {
    const target = this.router.serializeUrl(this.router.createUrlTree(commands));
    if (this.router.url.split(/[?#]/)[0] === target) {
      this.reopen.request();
      return true;
    }
    return this.router.navigate(commands);
  }
}
