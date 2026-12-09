import { Component, input, output } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';

export type AccountDeletionVisitor = 'signed-out' | 'signed-in' | 'paired';

@Component({
  selector: 'pk-account-deletion-guide',
  imports: [TranslocoPipe],
  template: `
    <main class="pk-auth-surface pk-auth-stage guide">
      <div class="pk-auth-frame guide-frame">
        <header class="pk-auth-brand">
          <img src="brand/mark-gold.svg" width="32" height="32" alt="" />
          <span>{{ 'cloud.common.product' | transloco }}</span>
        </header>
        <article class="pk-auth-card" aria-labelledby="deletion-guide-heading">
          <h1 class="pk-auth-title" id="deletion-guide-heading">
            {{ 'cloud.access.account.deletePage.heading' | transloco }}
          </h1>
          <p>{{ 'cloud.access.account.deletePage.intro' | transloco }}</p>

          <h2>{{ 'cloud.access.account.deletePage.removed.heading' | transloco }}</h2>
          <ul>
            <li>{{ 'cloud.access.account.deletePage.removed.account' | transloco }}</li>
            <li>{{ 'cloud.access.account.deletePage.removed.memberships' | transloco }}</li>
            <li>{{ 'cloud.access.account.deletePage.removed.signIns' | transloco }}</li>
            <li>{{ 'cloud.access.account.deletePage.removed.teams' | transloco }}</li>
            <li>{{ 'cloud.access.account.deletePage.removed.identity' | transloco }}</li>
          </ul>

          <h2>{{ 'cloud.access.account.deletePage.kept.heading' | transloco }}</h2>
          <ul>
            <li>{{ 'cloud.access.account.deletePage.kept.records' | transloco }}</li>
            <li>{{ 'cloud.access.account.deletePage.kept.computers' | transloco }}</li>
          </ul>

          <h2>{{ 'cloud.access.account.deletePage.steps.heading' | transloco }}</h2>
          <ol>
            <li>{{ 'cloud.access.account.deletePage.steps.signIn' | transloco }}</li>
            <li>{{ 'cloud.access.account.deletePage.steps.open' | transloco }}</li>
            <li>{{ 'cloud.access.account.deletePage.steps.confirm' | transloco }}</li>
          </ol>

          @if (visitor() === 'paired') {
            <p role="status">{{ 'cloud.access.account.deletePage.paired' | transloco }}</p>
          } @else {
            <button type="button" class="btn btn-primary pk-auth-primary" (click)="proceed.emit()">
              {{
                (visitor() === 'signed-in'
                  ? 'cloud.access.account.deletePage.continue'
                  : 'cloud.access.account.deletePage.signIn'
                ) | transloco
              }}
            </button>
          }
          @if (privacyUrl(); as url) {
            <a class="guide-privacy" [href]="url" target="_blank" rel="noopener">{{
              'cloud.access.account.privacy' | transloco
            }}</a>
          }
        </article>
      </div>
    </main>
  `,
  styles: `
    .guide {
      padding-block: calc(var(--pk-auth-page-top) / 2 + var(--pk-safe-top, 0px))
        calc(var(--pk-auth-page-bottom) + var(--pk-safe-bottom, 0px));
    }
    .guide-frame {
      inline-size: min(100%, 40rem);
    }
    .pk-auth-card {
      display: grid;
      gap: 0.75rem;
      justify-items: start;
    }
    .pk-auth-title {
      text-wrap: balance;
    }
    p,
    li {
      color: var(--pk-auth-ink);
      line-height: 1.55;
    }
    h2 {
      margin-block-start: 0.5rem;
      font-size: 1.0625rem;
      font-weight: 650;
    }
    ul,
    ol {
      display: grid;
      gap: 0.35rem;
      margin: 0;
      padding-inline-start: 1.25rem;
    }
    ul {
      list-style: disc;
    }
    ol {
      list-style: decimal;
    }
    .pk-auth-primary {
      margin-block-start: 0.5rem;
    }
    .guide-privacy {
      color: var(--pk-auth-muted);
      font-size: 0.875rem;
      text-decoration: underline;
    }
  `,
})
export class AccountDeletionGuide {
  readonly visitor = input.required<AccountDeletionVisitor>();
  readonly privacyUrl = input('');
  readonly proceed = output();
}
