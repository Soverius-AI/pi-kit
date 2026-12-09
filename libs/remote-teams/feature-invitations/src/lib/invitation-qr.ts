import { Component, computed, inject, input, signal } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudDialog, CloudInvitationLink, QrImage } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-invitation-qr',
  imports: [CloudDialog, TranslocoPipe, QrImage],
  template: `
    <button class="btn btn-ghost qr-trigger" type="button" (click)="open.set(true)">
      {{ 'cloud.teams.join.showQr' | transloco }}
    </button>
    @if (open()) {
      <pk-cloud-dialog
        [heading]="'cloud.teams.join.qr' | transloco"
        [closeLabel]="'cloud.common.close' | transloco"
        [description]="'cloud.teams.join.qrHelp' | transloco"
        (dismissed)="open.set(false)"
      >
        <pk-qr-image
          [value]="value()"
          [label]="'cloud.teams.join.qr' | transloco"
          [fallback]="'cloud.teams.join.qrFailed' | transloco"
          [pending]="'cloud.common.qr.creating' | transloco"
        />
      </pk-cloud-dialog>
    }
  `,
  styles: `
    .qr-trigger {
      min-block-size: 2.75rem;
      margin-top: 0.375rem;
      padding-inline: 0.5rem;
    }
  `,
})
export class InvitationQr {
  readonly token = input.required<string>();
  private readonly access = inject(RemoteAccessStore);
  protected readonly open = signal(false);
  protected readonly value = computed(() =>
    CloudInvitationLink.format({ origin: this.access.cloudOrigin(), token: this.token() }),
  );
}
