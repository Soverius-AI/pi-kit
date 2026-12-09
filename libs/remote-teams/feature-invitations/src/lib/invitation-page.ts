import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { CloudAccountStore, TeamInvitationStore } from '@pi-kit/remote-teams/data';
import { CloudNotices, CloudRoutes, CloudTextPipe } from '@pi-kit/remote-ui';
import { CloudInvitation } from './cloud-invitation';
import { InvitationQr } from './invitation-qr';

@Component({
  selector: 'pk-invitation-page',
  imports: [CloudInvitation, CloudTextPipe, InvitationQr],
  template: `
    @if (invitations.token(); as token) {
      <pk-cloud-invitation
        [token]="token"
        [signInProblem]="access.error() || notices.message() | cloudText"
        (joined)="joined($event)"
        (dismissed)="dismiss()"
        (switchAccount)="switchAccount()"
      />
      @if (!native) {
        <div class="invitation-qr-action"><pk-invitation-qr [token]="token" /></div>
      }
    }
  `,
  styles: `
    .invitation-qr-action {
      display: flex;
      justify-content: center;
      margin: 0 16px 24px;
    }
  `,
})
export class InvitationPage {
  private readonly router = inject(Router);
  private readonly accounts = inject(CloudAccountStore);
  protected readonly access = inject(RemoteAccessStore);
  protected readonly invitations = inject(TeamInvitationStore);
  protected readonly notices = inject(CloudNotices);
  protected readonly native = inject(CloudPlatform).native;

  protected async joined(team: string): Promise<void> {
    const connection = this.access.connection();
    const landing = await this.invitations.joined(team);
    if (connection !== this.access.connection()) return;
    if (!this.accounts.account()?.teams.some(({ id }) => id === team)) {
      await this.router.navigateByUrl('/', { replaceUrl: true });
      this.notices.show({ key: 'cloud.teams.join.joinedRetry' });
    } else if (landing.kind === 'sessions') {
      void this.router.navigate(CloudRoutes.toSessions(), { queryParams: { team }, replaceUrl: true });
    } else {
      void this.router.navigate(CloudRoutes.toWorkspace(landing.kind === 'computer' ? landing : { team }), {
        replaceUrl: true,
        state: { firstSession: true },
      });
    }
  }

  protected dismiss(): void {
    this.invitations.dismiss();
    void this.router.navigateByUrl('/', { replaceUrl: true });
  }

  protected async switchAccount(): Promise<void> {
    this.access.requestAccountSwitch();
    await this.access.signOut();
  }
}
