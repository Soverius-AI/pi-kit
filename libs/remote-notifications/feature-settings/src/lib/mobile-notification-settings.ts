import { Component, inject, output } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudDialog } from '@pi-kit/remote-ui';
import { MobileNotifications } from '@pi-kit/remote-notifications/data';

@Component({
  selector: 'pk-mobile-notification-settings',
  imports: [CloudDialog, TranslocoPipe],
  template: `
    <pk-cloud-dialog
      [heading]="'cloud.notifications.heading' | transloco"
      [closeLabel]="'cloud.common.close' | transloco"
      (dismissed)="dismissed.emit()"
    >
      <div class="notification-settings">
        <p>{{ 'cloud.notifications.help' | transloco }}</p>
        <p role="status">
          @switch (notifications.mode()) {
            @case ('denied') {
              {{ 'cloud.notifications.denied' | transloco }}
            }
            @case ('local') {
              {{ 'cloud.notifications.onConnected' | transloco }}
            }
            @case ('push') {
              {{ 'cloud.notifications.onAlways' | transloco }}
            }
            @case ('connecting') {
              {{ 'cloud.notifications.checking' | transloco }}
            }
          }
        </p>
      </div>
      <div class="dialog-actions">
        <button
          type="button"
          class="btn btn-primary"
          [disabled]="notifications.busy()"
          (click)="notifications.setEnabled(!notifications.enabled())"
        >
          {{ (notifications.enabled() ? 'cloud.notifications.disable' : 'cloud.notifications.enable') | transloco }}
        </button>
      </div>
    </pk-cloud-dialog>
  `,
  styles: ['.notification-settings { display: grid; gap: .75rem; } .notification-settings p { margin: 0; }'],
})
export class MobileNotificationSettings {
  protected readonly notifications = inject(MobileNotifications);
  readonly dismissed = output();
}
