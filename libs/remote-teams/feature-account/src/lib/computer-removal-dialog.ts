import { Component, inject, signal } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { TeamStore } from '@pi-kit/remote-teams/data';
import { CloudConfirmation, CloudNotices, CloudTextPipe } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-computer-removal-dialog',
  imports: [CloudConfirmation, CloudTextPipe, TranslocoPipe],
  template: `
    @if (teams.removal(); as remote) {
      <pk-cloud-confirmation
        [cancelLabel]="'cloud.common.cancel' | transloco"
        [heading]="'cloud.teams.computers.remove' | transloco"
        [description]="'cloud.teams.computers.removeBody' | transloco: { name: remote.name }"
        [action]="'cloud.teams.computers.remove' | transloco"
        [busyAction]="'cloud.common.removing' | transloco"
        [busy]="teams.removing()"
        [problem]="problem() | cloudText"
        [destructive]="true"
        (dismissed)="teams.cancelRemoval()"
        (confirmed)="remove()"
      />
    }
  `,
})
export class ComputerRemovalDialog {
  private readonly notices = inject(CloudNotices);
  protected readonly teams = inject(TeamStore);
  protected readonly problem = signal<CloudMessage | null>(null);

  protected async remove(): Promise<void> {
    if (this.teams.removing()) return;
    this.problem.set(null);
    try {
      const { name } = await this.teams.confirmRemoval();
      this.notices.show({ key: 'cloud.teams.computers.removed', params: { name } });
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.teams.computers.removeFailed'));
    }
  }
}
