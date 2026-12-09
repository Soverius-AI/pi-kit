import { Component, inject, input, output } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { TeamStore } from '@pi-kit/remote-teams/data';
import { CloudConfirmation, CloudTextPipe } from '@pi-kit/remote-ui';
import { TeamEditor } from './team-editor';

@Component({
  selector: 'pk-team-general-panel',
  imports: [CloudConfirmation, CloudTextPipe, TranslocoPipe],
  styleUrl: './team-settings.css',
  template: `
    <section class="panel">
      <header class="settings-heading">
        <div>
          <h2>{{ team().name }}</h2>
          <p>{{ 'cloud.teams.settings.deleteHelp' | transloco }}</p>
        </div>
        <button type="button" class="btn btn-sm btn-outline btn-error" (click)="editor.show('delete')">
          {{ 'cloud.teams.settings.delete' | transloco }}
        </button>
      </header>
    </section>
    @if (editor.current()) {
      <pk-cloud-confirmation
        [heading]="'cloud.teams.settings.delete' | transloco"
        [cancelLabel]="'cloud.common.cancel' | transloco"
        [description]="'cloud.teams.settings.deleteBody' | transloco"
        [action]="'cloud.teams.settings.delete' | transloco"
        [busyAction]="'cloud.common.deleting' | transloco"
        [destructive]="true"
        [busy]="editor.busy()"
        [problem]="editor.problem() | cloudText"
        (dismissed)="editor.close()"
        (confirmed)="delete(name.value)"
      >
        <label class="field-group">
          {{ 'cloud.teams.settings.typeToConfirm' | transloco: { name: team().name } }}
          <input #name class="input" name="team-name" autocomplete="off" data-cloud-focus required />
        </label>
      </pk-cloud-confirmation>
    }
  `,
})
export class TeamGeneralPanel {
  readonly team = input.required<RemoteTeamDetail>();
  readonly teamDeleted = output<string>();
  private readonly store = inject(TeamStore);
  protected readonly editor = new TeamEditor<'delete'>();

  protected async delete(typed: string): Promise<void> {
    const name = this.team().name;
    if (typed.trim() !== name) {
      this.editor.refuse('cloud.teams.settings.nameMismatch');
      return;
    }
    if (await this.editor.save(() => this.store.deleteTeam(name))) this.teamDeleted.emit(name);
  }
}
