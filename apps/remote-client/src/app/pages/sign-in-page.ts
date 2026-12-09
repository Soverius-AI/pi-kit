import { Component, inject } from '@angular/core';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { RemoteAccessStore } from '@pi-kit/remote-access/data';
import { NativeRemoteEntry } from '@pi-kit/remote-access/feature-entry';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { TeamInvitationStore } from '@pi-kit/remote-teams/data';
import { InvitationQr } from '@pi-kit/remote-teams/feature-invitations';
import { CloudNotices, CloudTextPipe } from '@pi-kit/remote-ui';
import { AccountDialogs } from '../account-dialogs';

@Component({
  selector: 'pk-sign-in-page',
  templateUrl: './sign-in-page.html',
  styleUrl: './sign-in-page.css',
  imports: [CloudTextPipe, InvitationQr, NativeRemoteEntry, PkIcon, PkNotice, TranslocoPipe],
})
export class SignInPage {
  protected readonly access = inject(RemoteAccessStore);
  protected readonly invitations = inject(TeamInvitationStore);
  protected readonly notices = inject(CloudNotices);
  protected readonly dialogs = inject(AccountDialogs);
  protected readonly native = inject(CloudPlatform).native;

  constructor() {
    void this.access.describe();
    if (this.native && this.access.switchAccount() && this.invitations.mobile()) this.dialogs.show('cloud', true);
  }
}
