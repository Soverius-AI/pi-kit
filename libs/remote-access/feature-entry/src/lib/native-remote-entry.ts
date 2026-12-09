import { Component, computed, inject, input, output, signal } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';
import { type CloudMessage, CloudProblem } from '@pi-kit/remote-cloud-http';
import { DirectRemote } from '@pi-kit/remote-access/data';
import { MobileAppLockSettings } from './mobile-app-lock-settings';
import { MobileTour } from './mobile-tour';

@Component({
  selector: 'pk-native-remote-entry',
  imports: [CloudDialog, TranslocoPipe, MobileAppLockSettings, MobileTour, PkIcon, CloudTextPipe],
  template: `
    @if (compact()) {
      <button type="button" class="btn btn-ghost" [disabled]="opening()" (click)="openHost()">
        <pk-icon name="monitor" /> {{ 'cloud.access.direct.heading' | transloco }}
      </button>
    } @else {
      <div class="welcome">
        <header class="welcome-bar">
          <h1>
            <img src="brand/mark-gold.svg" width="24" height="24" alt="" /> {{ 'cloud.common.remoteApp' | transloco }}
          </h1>
          @if (!restoring()) {
            <div class="welcome-bar-actions">
              @if (showTour()) {
                <button type="button" class="btn btn-ghost" (click)="finishTour()">
                  {{ 'cloud.access.tour.skip' | transloco }}
                </button>
              } @else {
                <button
                  type="button"
                  class="btn btn-ghost bar-icon"
                  [attr.aria-label]="'cloud.access.tour.show' | transloco"
                  (click)="showTour.set(true)"
                >
                  <pk-icon name="help-circle" [size]="22" />
                </button>
              }
              <button
                type="button"
                class="btn btn-ghost bar-icon"
                [attr.aria-label]="'cloud.access.appLock.heading' | transloco"
                (click)="appLockOpen.set(true)"
              >
                <pk-icon name="lock" [size]="20" />
              </button>
            </div>
          }
        </header>
        @if (restoring()) {
          <p class="welcome-loading" role="status">{{ 'cloud.access.native.restoring' | transloco }}</p>
        } @else {
          <div class="welcome-main">
            <div class="welcome-stage">
              @if (showTour()) {
                <pk-mobile-tour (finished)="finishTour()" />
              } @else {
                <div class="welcome-intro">
                  <h2>{{ 'cloud.access.entry.signInHeading' | transloco }}</h2>
                </div>
              }
            </div>
            <div class="welcome-actions">
              <ng-content />
              <button
                type="button"
                class="btn btn-primary entry-action"
                [attr.aria-label]="'cloud.access.native.signIn' | transloco"
                [disabled]="signingIn()"
                (click)="hostedCloud.emit()"
              >
                <pk-icon name="globe" [size]="22" />
                <span class="entry-copy">
                  <strong>{{
                    (signingIn() ? 'cloud.access.native.openingSignIn' : 'cloud.access.native.signIn') | transloco
                  }}</strong>
                  <small>{{ 'cloud.access.native.hostedAddress' | transloco }}</small>
                </span>
                <pk-icon name="arrow-right" [size]="18" />
              </button>
              <button
                type="button"
                class="btn cloud-button entry-action"
                [attr.aria-label]="'cloud.access.native.joinHeading' | transloco"
                [disabled]="signingIn()"
                (click)="cloud.emit('invitation')"
              >
                <pk-icon name="key" [size]="22" />
                <span class="entry-copy">
                  <strong>{{ 'cloud.access.native.joinHeading' | transloco }}</strong>
                  <small>{{ 'cloud.access.native.joinHelp' | transloco }}</small>
                </span>
                <pk-icon name="chevron-right" [size]="18" />
              </button>
              <button
                type="button"
                class="btn cloud-button entry-action"
                [attr.aria-label]="'cloud.access.direct.heading' | transloco"
                aria-describedby="entry-host-hint"
                [disabled]="opening() || signingIn()"
                (click)="openHost()"
              >
                <pk-icon name="monitor" [size]="22" />
                <span class="entry-copy">
                  <strong>{{ 'cloud.access.direct.heading' | transloco }}</strong>
                  <small id="entry-host-hint">{{ hostName() || ('cloud.access.direct.help' | transloco) }}</small>
                </span>
                <pk-icon name="arrow-right" [size]="18" />
              </button>
              <div class="pairing-actions">
                <button
                  type="button"
                  class="btn btn-ghost"
                  [disabled]="signingIn()"
                  (click)="cloud.emit('organization')"
                >
                  {{ 'cloud.access.native.otherServer' | transloco }}
                </button>
                @if (origin()) {
                  <button type="button" class="btn btn-ghost" [disabled]="signingIn()" (click)="changeHost()">
                    {{ 'cloud.access.direct.other' | transloco }}
                  </button>
                }
                <button type="button" class="btn btn-ghost" [disabled]="signingIn()" (click)="relay.emit()">
                  {{ 'cloud.access.pairing.throughRelay' | transloco }}
                </button>
                @if (privacyUrl(); as url) {
                  <a class="btn btn-ghost" [href]="url" target="_blank" rel="noopener">{{
                    'cloud.access.account.privacy' | transloco
                  }}</a>
                }
              </div>
            </div>
          </div>
        }
      </div>
    }
    @if (appLockOpen()) {
      @defer {
        <pk-mobile-app-lock-settings (dismissed)="appLockOpen.set(false)" />
      }
    }
    @if (editing()) {
      <pk-cloud-dialog
        [heading]="'cloud.access.direct.heading' | transloco"
        [closeLabel]="'cloud.common.close' | transloco"
        [description]="'cloud.access.direct.dialogHelp' | transloco"
        [problem]="problem() | cloudText"
        [busy]="opening()"
        (dismissed)="editing.set(false)"
      >
        <form class="dialog-fields" (submit)="$event.preventDefault(); openAddress(host.value)">
          <label class="field-group">
            {{ 'cloud.access.direct.address' | transloco }}
            <input
              #host
              type="url"
              inputmode="url"
              enterkeyhint="go"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              class="input"
              [value]="origin()"
              required
              [placeholder]="'cloud.access.direct.addressPlaceholder' | transloco"
            />
          </label>
          <div class="dialog-actions">
            <button type="button" class="btn" [disabled]="opening()" (click)="editing.set(false)">
              {{ 'cloud.common.cancel' | transloco }}
            </button>
            <button type="submit" class="btn btn-primary" [disabled]="opening()">
              {{ 'cloud.access.direct.openWorkbench' | transloco }}
            </button>
          </div>
        </form>
      </pk-cloud-dialog>
    }
  `,
  styleUrl: './native-remote-entry.css',
})
export class NativeRemoteEntry {
  private readonly direct = inject(DirectRemote);
  readonly compact = input(false);
  readonly restoring = input(false);
  readonly signingIn = input(false);
  readonly privacyUrl = input('');
  readonly hostedCloud = output<void>();
  readonly cloud = output<'invitation' | 'organization'>();
  readonly relay = output<void>();
  protected readonly showTour = signal(false);
  protected readonly origin = signal(this.direct.savedOrigin());
  protected readonly hostName = computed(() => this.origin().replace(/^https:\/\//, ''));
  protected readonly appLockOpen = signal(false);
  protected readonly editing = signal(false);
  protected readonly opening = signal(false);
  protected readonly problem = signal<CloudMessage | null>(null);

  protected finishTour(): void {
    this.showTour.set(false);
  }

  protected openHost(): void {
    if (this.origin()) void this.openAddress(this.origin());
    else this.changeHost();
  }

  protected changeHost(): void {
    this.problem.set(null);
    this.editing.set(true);
  }

  protected async openAddress(value: string): Promise<void> {
    if (this.opening()) return;
    const url = DirectRemote.address(value);
    if (!url) {
      this.editing.set(true);
      this.problem.set({ key: 'cloud.access.direct.invalid' });
      return;
    }
    this.opening.set(true);
    this.problem.set(null);
    try {
      await this.direct.open(url);
      this.origin.set(url.origin);
      this.editing.set(false);
    } catch (error) {
      this.editing.set(true);
      this.problem.set(error instanceof CloudProblem ? error.detail : { key: 'cloud.access.direct.failed' });
    } finally {
      this.opening.set(false);
    }
  }
}
