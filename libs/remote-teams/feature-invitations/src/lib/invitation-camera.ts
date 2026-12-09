import { Component, computed, inject, output } from '@angular/core';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import {
  CloudDialog,
  CloudInvitationLink,
  QrCamera,
  type CloudInvitationAddress,
  type QrCameraLabels,
} from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-invitation-camera',
  imports: [CloudDialog, TranslocoPipe, QrCamera],
  template: `
    <pk-cloud-dialog
      [heading]="'cloud.teams.join.scan' | transloco"
      [closeLabel]="'cloud.common.close' | transloco"
      [description]="'cloud.teams.join.scanHelp' | transloco"
      (dismissed)="dismissed.emit()"
    >
      <pk-qr-camera
        [accepts]="acceptsInvitation"
        [labels]="cameraLabels()"
        (scanned)="openInvitation($event)"
        (dismissed)="dismissed.emit()"
      />
    </pk-cloud-dialog>
  `,
})
export class InvitationCamera {
  readonly dismissed = output();
  readonly scanned = output<CloudInvitationAddress>();
  protected readonly acceptsInvitation = (value: string): boolean => !!CloudInvitationLink.parse(value);
  private readonly language = inject(Language);
  protected readonly cameraLabels = computed<QrCameraLabels>(() => ({
    preview: this.language.t('cloud.common.camera.preview'),
    chooseImage: this.language.t('cloud.common.camera.chooseImage'),
    opening: this.language.t('cloud.common.camera.opening'),
    scanning: this.language.t('cloud.common.camera.scanning'),
    invalid: this.language.t('cloud.teams.join.invalidQr'),
    unreadable: this.language.t('cloud.common.camera.unreadable'),
    unavailable: this.language.t('cloud.common.camera.unavailable'),
    blocked: this.language.t('cloud.common.camera.blocked'),
  }));

  protected openInvitation(value: string): void {
    const invitation = CloudInvitationLink.parse(value);
    if (invitation) this.scanned.emit(invitation);
  }
}
