import { Component, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { AccountDeletionStore, RemoteAccessStore } from '@pi-kit/remote-access/data';
import { CloudConfirmation, CloudTextPipe } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-account-deletion',
  imports: [CloudConfirmation, CloudTextPipe, TranslocoPipe],
  host: { style: 'display: contents' },
  template: `
    @if (store.plan(); as plan) {
      @let signIn = plan.signIn === 'required';
      <pk-cloud-confirmation
        [heading]="'cloud.access.account.delete.heading' | transloco"
        [description]="'cloud.access.account.delete.body' | transloco"
        [cancelLabel]="'cloud.common.cancel' | transloco"
        [action]="
          (signIn ? 'cloud.access.account.delete.signInAgain' : 'cloud.access.account.delete.heading') | transloco
        "
        [busyAction]="(signIn ? 'cloud.common.signingIn' : 'cloud.common.deleting') | transloco"
        [destructive]="!signIn"
        [busy]="store.deleting() || access.signingIn()"
        [problem]="problem() | cloudText"
        (dismissed)="close()"
        (confirmed)="signIn ? signInAgain() : delete()"
      >
        @if (plan.teams.length) {
          <div class="deleted-teams">
            <p id="deleted-teams-label">{{ 'cloud.access.account.delete.teams' | transloco }}</p>
            <ul aria-labelledby="deleted-teams-label">
              @for (team of plan.teams; track team.id) {
                <li>
                  <strong>{{ team.name }}</strong>
                  <small>{{
                    'cloud.access.account.delete.teamLoss'
                      | transloco: { members: team.otherMembers, computers: team.computers }
                  }}</small>
                </li>
              }
            </ul>
          </div>
        }
        @if (plan.memberships) {
          <p>
            {{
              (plan.memberships === 1
                ? 'cloud.access.account.delete.left.one'
                : 'cloud.access.account.delete.left.other'
              ) | transloco: { count: plan.memberships }
            }}
          </p>
        }
        <p>{{ 'cloud.access.account.delete.anonymised' | transloco }}</p>
        @if (plan.identity === 'deleted') {
          <p>{{ 'cloud.access.account.delete.identityDeleted' | transloco }}</p>
        } @else {
          <p>
            {{ 'cloud.access.account.delete.identityKept' | transloco }}
            @if (access.accountSecurityUrl(); as url) {
              <a class="link" [href]="url" target="_blank" rel="noopener">{{
                'cloud.access.account.delete.identityWhere' | transloco
              }}</a>
            }
          </p>
        }
        @if (signIn) {
          <p role="status">{{ 'cloud.access.account.delete.signInFirst' | transloco }}</p>
        } @else {
          <label class="field-group">
            {{ 'cloud.access.account.delete.typeEmail' | transloco: { email: plan.email } }}
            <input
              #email
              class="input"
              type="email"
              name="account-email"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              data-cloud-focus
              required
            />
          </label>
        }
      </pk-cloud-confirmation>
    }
  `,
  styles: `
    .deleted-teams {
      display: grid;
      gap: 0.35rem;
    }
    ul {
      margin: 0;
      padding-inline-start: 1.25rem;
      list-style: disc;
    }
    li {
      overflow-wrap: anywhere;
    }
    li + li {
      margin-block-start: 0.3rem;
    }
    strong {
      display: block;
      font-weight: 500;
    }
    small {
      color: var(--pk-muted);
    }
  `,
})
export class AccountDeletion {
  readonly closed = output();
  protected readonly store = inject(AccountDeletionStore);
  protected readonly access = inject(RemoteAccessStore);
  protected readonly problem = signal<CloudMessage | null>(null);
  private readonly email = viewChild<ElementRef<HTMLInputElement>>('email');

  protected close(): void {
    if (this.store.deleting() || this.access.signingIn()) return;
    this.store.close();
    this.closed.emit();
  }

  protected async delete(): Promise<void> {
    this.problem.set(null);
    try {
      await this.store.confirm(this.email()?.nativeElement.value ?? '');
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.access.account.delete.failed'));
    }
  }

  protected async signInAgain(): Promise<void> {
    this.problem.set(null);
    try {
      await this.store.signInAgain();
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.access.signIn.failed'));
    }
  }
}
