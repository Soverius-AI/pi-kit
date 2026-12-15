import { Component, computed, effect, inject, model, signal, untracked } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { AccountDeletionStore, RemoteAccessStore } from '@pi-kit/remote-access/data';
import { CloudCompactLayout, CloudTextPipe } from '@pi-kit/remote-ui';
import { AccountDeletion } from './account-deletion';

@Component({
  selector: 'pk-account-settings',
  imports: [AccountDeletion, CloudTextPipe, PkIcon, TranslocoPipe],
  host: { style: 'display: contents' },
  template: `
    @if (compact()) {
      <div class="page-heading">
        <div>
          <h1>{{ 'cloud.access.account.settings' | transloco }}</h1>
          <p>{{ 'cloud.access.account.settingsHelp' | transloco }}</p>
        </div>
      </div>
    }
    <div class="account-settings">
      @if (securityUrl() || access.privacyUrl()) {
        <section class="panel" aria-labelledby="account-links-heading">
          <header class="account-heading">
            <h2 id="account-links-heading">{{ 'cloud.access.account.links' | transloco }}</h2>
          </header>
          <ul class="account-links">
            @if (access.privacyUrl(); as url) {
              <li>
                <a [href]="url" target="_blank" rel="noopener">
                  <span>
                    <strong>{{ 'cloud.access.account.privacy' | transloco }}</strong>
                    <small>{{ 'cloud.access.account.privacyHelp' | transloco }}</small>
                  </span>
                  <pk-icon name="arrow-right" />
                </a>
              </li>
            }
            @if (securityUrl(); as url) {
              <li>
                <a [href]="url" target="_blank" rel="noopener">
                  <span>
                    <strong>{{ 'cloud.access.account.security' | transloco }}</strong>
                    <small>{{ 'cloud.access.account.securityHelp' | transloco }}</small>
                  </span>
                  <pk-icon name="arrow-right" />
                </a>
              </li>
            }
          </ul>
        </section>
      }
      <section class="panel" aria-labelledby="account-delete-heading">
        <header class="account-heading">
          <div>
            <h2 id="account-delete-heading">{{ 'cloud.access.account.delete.heading' | transloco }}</h2>
            <p>{{ 'cloud.access.account.delete.help' | transloco }}</p>
          </div>
          <button
            type="button"
            class="btn btn-sm btn-outline btn-error"
            [disabled]="store.loading()"
            (click)="confirming.set(true)"
          >
            @if (store.loading()) {
              <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
            }
            {{ 'cloud.access.account.delete.heading' | transloco }}
          </button>
        </header>
        @if (problem()) {
          <p class="account-problem" role="alert">{{ problem() | cloudText }}</p>
        }
      </section>
    </div>
    @if (confirming()) {
      <pk-account-deletion (closed)="confirming.set(false)" />
    }
  `,
  styles: `
    .account-settings {
      display: grid;
      gap: var(--cloud-gap, 16px);
      grid-template-columns: minmax(0, 1fr);
    }
    .account-heading {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.6rem 1rem;
      padding: 16px;
    }
    .account-heading p {
      margin-top: 0.3rem;
    }
    .account-links {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .account-links a {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.8rem 1.15rem;
      border-top: 1px solid var(--pk-hair);
    }
    .account-links a:is(:hover, :focus-visible) {
      background: color-mix(in srgb, var(--color-primary) 7%, var(--pk-sheet));
    }
    .account-links li:last-child a {
      border-radius: 0 0 var(--pk-radius-sheet) var(--pk-radius-sheet);
    }
    .account-links span {
      display: grid;
      gap: 0.2rem;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .account-links strong {
      font-weight: 500;
    }
    .account-links small,
    .account-links .pk-icon {
      color: var(--pk-muted);
    }
    .account-problem {
      padding: 0 16px 16px;
      color: var(--color-error);
      overflow-wrap: anywhere;
    }
  `,
})
export class AccountSettings {
  readonly confirming = model(false);
  protected readonly access = inject(RemoteAccessStore);
  protected readonly store = inject(AccountDeletionStore);
  protected readonly compact = inject(CloudCompactLayout).compact;
  protected readonly problem = signal<CloudMessage | null>(null);
  protected readonly securityUrl = computed(() =>
    this.access.connection()?.mode === 'browser' ? this.access.accountSecurityUrl() : '',
  );

  constructor() {
    void this.access.describe();
    effect(() => {
      if (this.confirming()) untracked(() => void this.open());
    });
  }

  private async open(): Promise<void> {
    if (!this.access.connection() || this.store.plan() || this.store.loading()) return;
    this.problem.set(null);
    try {
      await this.store.open();
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.access.account.delete.previewFailed'));
      this.confirming.set(false);
    }
  }
}
