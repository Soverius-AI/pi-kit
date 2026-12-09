import { Component, computed, inject, input, output, signal } from '@angular/core';
import { MobileCloudSession, type RemoteMobileConnection } from '@pi-kit/remote-access/data';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { parseCloudOrigin } from '@pi-kit/remote-protocol';
import { type CloudMessage, CloudProblem } from '@pi-kit/remote-cloud-http';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudInvitationLink, CloudTextPipe, type CloudInvitationAddress } from '@pi-kit/remote-ui';

export type NativeCloudSignIn = { connection: RemoteMobileConnection; invitation?: CloudInvitationAddress };

@Component({
  selector: 'pk-native-cloud-access',
  imports: [PkIcon, PkNotice, TranslocoPipe, CloudTextPipe],
  template: `
    <form
      class="field-group"
      novalidate
      [attr.aria-busy]="pending()"
      (submit)="$event.preventDefault(); openCloud(cloudUrl.value)"
    >
      <label for="cloud-origin">{{
        (inviteOnly() ? 'cloud.teams.join.link' : 'cloud.common.cloudUrl') | transloco
      }}</label>
      <input
        #cloudUrl
        id="cloud-origin"
        class="input"
        type="url"
        inputmode="url"
        autocomplete="off"
        autocapitalize="none"
        spellcheck="false"
        required
        maxlength="2048"
        [placeholder]="
          (inviteOnly() ? 'cloud.access.native.pasteInvitation' : 'cloud.access.native.urlPlaceholder') | transloco
        "
        [value]="cloudOrigin()"
        [disabled]="pending()"
        [attr.aria-invalid]="invalid() ? 'true' : null"
        [attr.aria-describedby]="error() ? 'cloud-access-error' : null"
        (input)="error.set(null); invalid.set(false)"
      />
      <button type="submit" class="btn btn-primary" [disabled]="pending()">
        {{ (pending() ? 'cloud.common.signingIn' : 'cloud.access.entry.signIn') | transloco }}
        <pk-icon name="arrow-right" />
      </button>
      @if (error()) {
        <pk-notice id="cloud-access-error" tone="error" [text]="error() | cloudText" />
      }
      <div class="work-options">
        @if (inviteOnly()) {
          <button type="button" class="btn btn-ghost" [disabled]="pending()" (click)="scanning.set(true)">
            {{ 'cloud.teams.join.scan' | transloco }}
          </button>
        }
        <button type="button" class="btn btn-ghost" [disabled]="pending()" (click)="openCloud(cloudUrl.value, true)">
          {{ 'cloud.access.native.otherAccount' | transloco }}
        </button>
      </div>
    </form>
    <ng-content />
  `,
  styles: `
    .input {
      font-size: 1rem;
      min-block-size: var(--pk-auth-control-height, 3rem);
    }
    .btn-primary {
      justify-self: stretch;
      justify-content: space-between;
      min-block-size: var(--pk-auth-control-height, 3rem);
      margin-block-start: 0.25rem;
      border-radius: var(--pk-mobile-button-radius, 0.75rem);
    }
    .work-options {
      display: flex;
      flex-wrap: wrap;
      margin-inline: -0.5rem;
    }
    .work-options .btn {
      min-block-size: 2.75rem;
      padding-inline: 0.5rem;
      color: var(--pk-auth-muted, var(--pk-muted));
    }
  `,
})
export class NativeCloudAccess {
  private readonly mobile = inject(MobileCloudSession);
  readonly signedIn = output<NativeCloudSignIn>();
  readonly switchAccount = input(false);
  readonly inviteOnly = input(false);
  readonly invitation = input<CloudInvitationAddress>();
  readonly scanning = signal(false);
  private readonly scannedInvitation = signal<CloudInvitationAddress | undefined>(undefined);
  protected readonly cloudOrigin = computed(() => {
    const invitation = this.scannedInvitation() ?? this.invitation();
    return invitation ? CloudInvitationLink.format(invitation) : this.inviteOnly() ? '' : this.mobile.savedOrigin();
  });
  protected readonly pending = signal(false);
  protected readonly invalid = signal(false);
  protected readonly error = signal<CloudMessage | null>(null);

  useScannedInvitation(invitation: CloudInvitationAddress): void {
    this.scanning.set(false);
    this.scannedInvitation.set(invitation);
    this.error.set(null);
    this.invalid.set(false);
  }

  protected async openCloud(value: string, switchAccount = this.switchAccount()): Promise<void> {
    if (this.pending()) return;
    const invitation = CloudInvitationLink.parse(value);
    const origin = invitation?.origin ?? parseCloudOrigin(value);
    if (!origin || (this.inviteOnly() && !invitation)) {
      this.invalid.set(true);
      this.error.set({
        key: this.inviteOnly() ? 'cloud.access.native.invitationRequired' : 'cloud.access.native.urlRequired',
      });
      return;
    }
    this.error.set(null);
    this.invalid.set(false);
    this.pending.set(true);
    try {
      const connection = await this.mobile.signIn(origin, switchAccount);
      if (!connection) return;
      this.signedIn.emit({ connection, invitation });
    } catch (error) {
      this.error.set(CloudProblem.of(error, 'cloud.access.signIn.failed'));
    } finally {
      this.pending.set(false);
    }
  }
}
