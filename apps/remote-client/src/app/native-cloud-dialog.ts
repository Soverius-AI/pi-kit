import { Component, inject } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { RemoteAccessStore } from '@pi-kit/remote-access/data';
import { NativeCloudAccess, type NativeCloudSignIn } from '@pi-kit/remote-access/feature-entry';
import { TeamInvitationStore } from '@pi-kit/remote-teams/data';
import { InvitationCamera } from '@pi-kit/remote-teams/feature-invitations';
import { CloudDialog } from '@pi-kit/remote-ui';
import { AccountDialogs } from './account-dialogs';

@Component({
  selector: 'pk-native-cloud-dialog',
  imports: [CloudDialog, InvitationCamera, NativeCloudAccess, TranslocoPipe],
  template: `
    <pk-cloud-dialog
      [heading]="
        (dialogs.inviteOnly() ? 'cloud.access.native.joinHeading' : 'cloud.access.native.otherServer') | transloco
      "
      [closeLabel]="'cloud.common.close' | transloco"
      (dismissed)="dialogs.close()"
    >
      <pk-native-cloud-access
        #cloudAccess
        [switchAccount]="access.switchAccount()"
        [inviteOnly]="dialogs.inviteOnly()"
        [invitation]="dialogs.inviteOnly() ? invitations.mobile() : undefined"
        (signedIn)="finish($event)"
      >
        @if (cloudAccess.scanning()) {
          <pk-invitation-camera
            (scanned)="cloudAccess.useScannedInvitation($event)"
            (dismissed)="cloudAccess.scanning.set(false)"
          />
        }
      </pk-native-cloud-access>
    </pk-cloud-dialog>
  `,
})
export class NativeCloudDialog {
  protected readonly access = inject(RemoteAccessStore);
  protected readonly invitations = inject(TeamInvitationStore);
  protected readonly dialogs = inject(AccountDialogs);

  protected finish({ connection, invitation }: NativeCloudSignIn): void {
    this.invitations.receive(invitation);
    this.dialogs.close();
    this.access.activate(connection);
  }
}
