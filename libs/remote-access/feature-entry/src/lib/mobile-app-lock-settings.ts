import { Component, OnInit, inject, output, signal } from '@angular/core';
import { CloudNativeError, CloudPlatform, type CloudAppLock } from '@pi-kit/remote-platform';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';
import { type CloudMessage } from '@pi-kit/remote-cloud-http';

@Component({
  selector: 'pk-mobile-app-lock-settings',
  imports: [CloudDialog, TranslocoPipe, PkIcon, CloudTextPipe],
  template: `
    <pk-cloud-dialog
      [heading]="'cloud.access.appLock.heading' | transloco"
      [closeLabel]="'cloud.common.close' | transloco"
      [description]="'cloud.access.appLock.help' | transloco"
      [busy]="busy()"
      [problem]="problem() | cloudText"
      (dismissed)="dismissed.emit()"
    >
      @if (state(); as settings) {
        <label class="lock-option">
          <span class="feature-icon"><pk-icon name="lock" [size]="20" /></span>
          <span class="lock-option-copy">
            <strong>{{ 'cloud.access.appLock.toggle' | transloco }}</strong>
            <small>{{ 'cloud.access.appLock.toggleHelp' | transloco }}</small>
          </span>
          <input
            #toggle
            type="checkbox"
            role="switch"
            [attr.aria-label]="'cloud.access.appLock.toggle' | transloco"
            class="toggle toggle-primary"
            [checked]="settings.enabled"
            [disabled]="busy() || (!settings.enabled && !settings.available)"
            (change)="change(toggle, settings.enabled)"
          />
        </label>
        <p class="lock-help" role="status">
          @if (busy()) {
            {{ 'cloud.access.appLock.confirm' | transloco }}
          } @else if (!settings.enabled && !settings.available) {
            {{ 'cloud.access.appLock.setUp' | transloco }}
          } @else {
            {{
              'cloud.access.appLock.method'
                | transloco
                  : {
                      method:
                        settings.method === 'Biometrics'
                          ? ('cloud.access.appLock.biometrics' | transloco)
                          : settings.method,
                    }
            }}
          }
        </p>
      } @else if (busy()) {
        <p role="status">{{ 'cloud.access.appLock.checking' | transloco }}</p>
      }
    </pk-cloud-dialog>
  `,
  styles: `
    .lock-option {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
      gap: 0.75rem;
      padding: 0.8rem;
      border-radius: 1rem;
      background: var(--pk-tint);
      cursor: pointer;
    }
    .lock-option:has(:disabled) {
      cursor: default;
    }
    .feature-icon {
      border-radius: 0.75rem;
    }
    .lock-option-copy {
      display: grid;
      gap: 0.15rem;
      line-height: 1.35;
    }
    .lock-option-copy strong {
      font-size: 0.9375rem;
      font-weight: 650;
    }
    .lock-option-copy small,
    .lock-help {
      color: var(--pk-muted);
      font-size: 0.8125rem;
      line-height: 1.45;
    }
    .lock-help {
      margin: 0.65rem 0.25rem 0;
    }
  `,
})
export class MobileAppLockSettings implements OnInit {
  readonly dismissed = output();
  private readonly platform = inject(CloudPlatform);
  protected readonly state = signal<CloudAppLock | null>(null);
  protected readonly busy = signal(true);
  protected readonly problem = signal<CloudMessage | null>(null);

  ngOnInit(): void {
    void this.loadState();
  }

  private async loadState(): Promise<void> {
    try {
      this.state.set(await this.platform.appLock());
    } catch (error) {
      this.problem.set({ key: CloudNativeError.key(error, 'cloud.access.appLock.checkFailed') });
    } finally {
      this.busy.set(false);
    }
  }

  protected async change(toggle: HTMLInputElement, enabled: boolean): Promise<void> {
    toggle.checked = enabled;
    if (this.busy()) return;
    this.busy.set(true);
    this.problem.set(null);
    try {
      this.state.set(await this.platform.setAppLock(!enabled));
    } catch (error) {
      this.problem.set({ key: CloudNativeError.key(error, 'cloud.access.appLock.changeFailed') });
    } finally {
      this.busy.set(false);
    }
  }
}
