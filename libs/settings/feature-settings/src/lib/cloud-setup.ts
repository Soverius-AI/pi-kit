import { Component, output } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudLinkPanel } from './cloud-link';

/** Keep the pairing form out of the initial renderer bundle, just like SettingsWindow. */
@Component({
  selector: 'pk-cloud-setup',
  imports: [CloudLinkPanel, TranslocoPipe],
  template: `
    @defer (on immediate) {
      <pk-cloud-link [embedded]="true" (changed)="connected.emit()" (dismissed)="dismissed.emit()" />
    } @loading {
      <p role="status">{{ 'settings.remoteAccessSection.cloudLink.checking' | transloco }}</p>
    } @error {
      <p role="alert">{{ 'settings.remoteAccessSection.cloudLink.statusFailed' | transloco }}</p>
      <button type="button" class="btn btn-sm" (click)="dismissed.emit()">
        {{ 'settings.remoteAccessSection.cloudLink.back' | transloco }}
      </button>
    }
  `,
})
export class CloudSetup {
  readonly connected = output();
  readonly dismissed = output();
}
