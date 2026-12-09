import { Component, inject, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudAccountStore } from '@pi-kit/remote-teams/data';
import { CloudDialog, CloudRoutes, CloudTextPipe } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-create-team-dialog',
  imports: [CloudDialog, CloudTextPipe, TranslocoPipe],
  template: `
    <pk-cloud-dialog
      [heading]="'cloud.teams.create.heading' | transloco"
      [closeLabel]="'cloud.common.close' | transloco"
      [description]="'cloud.teams.create.help' | transloco"
      [busy]="accounts.creating()"
      [problem]="problem() | cloudText"
      (dismissed)="close()"
    >
      <form class="dialog-fields" (submit)="create($event)">
        <label class="field-group">
          {{ 'cloud.teams.create.name' | transloco }}
          <input class="input" name="name" required maxlength="80" />
        </label>
        <div class="dialog-actions">
          <button class="btn" type="button" (click)="close()">
            {{ 'cloud.common.cancel' | transloco }}
          </button>
          <button class="btn btn-primary" type="submit">
            {{ (accounts.creating() ? 'cloud.common.creating' : 'cloud.teams.create.heading') | transloco }}
          </button>
        </div>
      </form>
    </pk-cloud-dialog>
  `,
})
export class CreateTeamDialog {
  private readonly router = inject(Router);
  protected readonly accounts = inject(CloudAccountStore);
  protected readonly problem = signal<CloudMessage | null>(null);
  readonly closed = output();

  protected close(): void {
    if (!this.accounts.creating()) this.closed.emit();
  }

  protected async create(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement) || this.accounts.creating()) return;
    const name = String(new FormData(event.currentTarget).get('name') ?? '');
    const from = this.router.url;
    this.problem.set(null);
    try {
      const team = await this.accounts.createTeam(name);
      this.closed.emit();
      if (this.router.url === from) void this.router.navigate(CloudRoutes.toWorkspace({ team }));
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.teams.problems.create'));
    }
  }
}
