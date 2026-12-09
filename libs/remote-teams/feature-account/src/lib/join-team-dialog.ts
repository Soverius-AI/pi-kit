import { Component, inject, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { TeamInvitationStore } from '@pi-kit/remote-teams/data';
import { CloudDialog, CloudRoutes, CloudTextPipe } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-join-team-dialog',
  imports: [CloudDialog, CloudTextPipe, TranslocoPipe],
  template: `
    <pk-cloud-dialog
      [heading]="'cloud.teams.join.joinATeam' | transloco"
      [closeLabel]="'cloud.common.close' | transloco"
      [description]="'cloud.teams.join.pasteHelp' | transloco"
      [problem]="problem() | cloudText"
      (dismissed)="closed.emit()"
    >
      <form class="dialog-fields" (submit)="review($event)">
        <label class="field-group">
          {{ 'cloud.teams.join.link' | transloco }}
          <input class="input" name="invitation" type="url" required maxlength="2048" />
        </label>
        <div class="dialog-actions">
          <button class="btn" type="button" (click)="closed.emit()">
            {{ 'cloud.common.cancel' | transloco }}
          </button>
          <button class="btn btn-primary" type="submit">{{ 'cloud.teams.join.review' | transloco }}</button>
        </div>
      </form>
    </pk-cloud-dialog>
  `,
})
export class JoinTeamDialog {
  private readonly router = inject(Router);
  private readonly invitations = inject(TeamInvitationStore);
  protected readonly problem = signal<CloudMessage | null>(null);
  readonly closed = output();

  protected review(event: SubmitEvent): void {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    try {
      this.invitations.review(String(new FormData(event.currentTarget).get('invitation') ?? ''));
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.teams.join.wrongLink'));
      return;
    }
    this.closed.emit();
    void this.router.navigate(['/', CloudRoutes.invitation]);
  }
}
