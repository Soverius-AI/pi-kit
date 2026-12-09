import { Component, DestroyRef, inject, input, output, resource, signal } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudInvitationsApi } from '@pi-kit/remote-teams/data';
import { CloudTextPipe } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-cloud-invitation',
  template: `
    <main class="panel invitation" aria-labelledby="invite-heading">
      <div class="brand">
        <img src="brand/mark-gold.svg" width="30" height="30" alt="" />
        <span>{{ 'cloud.common.product' | transloco }}</span>
      </div>
      @if (review.hasValue()) {
        @let invite = review.value();
        <h1 id="invite-heading">{{ 'cloud.teams.join.heading' | transloco: { team: invite.team } }}</h1>
        @if (invite.state === 'pending') {
          <p>
            {{ (invite.role === 'viewer' ? 'cloud.teams.join.asViewer' : 'cloud.teams.join.asOperator') | transloco }}
          </p>
        } @else {
          <p>{{ 'cloud.teams.join.alreadyMember' | transloco }}</p>
        }
        @if (problem()) {
          <pk-notice tone="error" [text]="problem() | cloudText" />
        }
        <div class="actions">
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="join()">
            {{
              (invite.state === 'accepted'
                ? 'cloud.teams.join.openTeam'
                : busy()
                  ? 'cloud.teams.join.joining'
                  : 'cloud.teams.join.joinTeam'
              ) | transloco
            }}
          </button>
          <button type="button" class="btn" [disabled]="busy()" (click)="dismissed.emit()">
            {{ 'cloud.teams.join.toWorkspace' | transloco }}
          </button>
        </div>
      } @else {
        <h1 id="invite-heading">{{ 'cloud.teams.join.title' | transloco }}</h1>
        @if (review.error(); as error) {
          <pk-notice tone="error" [text]="signInProblem() || (message(error) | cloudText)" />
          <div class="actions">
            @if (canSwitchAccount(error)) {
              <button type="button" class="btn btn-primary" (click)="switchAccount.emit()">
                {{ 'cloud.teams.join.switchAccount' | transloco }}
              </button>
            }
            <button type="button" class="btn" (click)="dismissed.emit()">
              {{ 'cloud.teams.join.toWorkspace' | transloco }}
            </button>
          </div>
        } @else {
          <p role="status">{{ 'cloud.teams.join.checking' | transloco }}</p>
        }
      }
    </main>
  `,
  styles: `
    .invitation {
      display: grid;
      gap: 16px;
      margin: min(14vh, 100px) auto 24px;
      padding: clamp(20px, 5vw, 36px);
      width: min(480px, calc(100% - 32px));
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
    }
  `,
  imports: [CloudTextPipe, PkNotice, TranslocoPipe],
})
export class CloudInvitation {
  readonly token = input.required<string>();
  readonly signInProblem = input('');
  readonly joined = output<string>();
  readonly dismissed = output();
  readonly switchAccount = output();
  private readonly api = new CloudInvitationsApi();
  private readonly lifecycle = new AbortController();
  protected readonly busy = signal(false);
  protected readonly problem = signal<CloudMessage | null>(null);
  protected readonly review = resource({
    params: () => this.token(),
    loader: ({ params, abortSignal }) => this.api.review(params, false, abortSignal),
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.lifecycle.abort());
  }

  protected canSwitchAccount(error: unknown): boolean {
    return !!error && typeof error === 'object' && 'status' in error && error.status === 403;
  }

  protected message(error: unknown): CloudMessage {
    return CloudProblem.of(error, 'cloud.teams.invitations.problems.open');
  }

  protected async join(): Promise<void> {
    if (!this.review.hasValue() || this.busy()) return;
    const { state, teamId } = this.review.value();
    if (state === 'accepted') {
      this.joined.emit(teamId);
      return;
    }
    this.busy.set(true);
    this.problem.set(null);
    const { signal } = this.lifecycle;
    try {
      const invite = await this.api.review(this.token(), true, signal);
      if (!signal.aborted) this.joined.emit(invite.teamId);
    } catch (error) {
      if (!signal.aborted) this.problem.set(this.message(error));
    } finally {
      if (!signal.aborted) this.busy.set(false);
    }
  }
}
