import { Component, input, output } from '@angular/core';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';

@Component({
  imports: [TranslocoPipe],
  selector: 'pk-workspace-team-picker',
  host: { style: 'display: contents' },
  template: `
    @if (account(); as cloud) {
      @if (cloud.teams.length) {
        <label class="picker">
          <span>{{ 'cloud.teams.picker.label' | transloco }}</span>
          <select
            #team
            class="select"
            [attr.aria-label]="'cloud.teams.picker.label' | transloco"
            [class.select-sm]="!compact()"
            [value]="selectedTeam()"
            (change)="selected.emit(team.value)"
          >
            <option value="" [disabled]="!cloud.personal" [selected]="!selectedTeam()">
              {{ (cloud.personal ? 'cloud.common.personalComputers' : 'cloud.teams.picker.select') | transloco }}
            </option>
            @for (option of cloud.teams; track option.id) {
              <option [value]="option.id" [selected]="option.id === selectedTeam()">{{ option.name }}</option>
            }
          </select>
        </label>
      }
    }
  `,
  styles: `
    .picker {
      display: grid;
      min-width: 0;
      grid-template-columns: minmax(0, 1fr);
      gap: 0.45rem;
    }
    .picker > span {
      color: var(--pk-muted);
      font-size: 0.82rem;
    }
    .select {
      width: 100%;
      min-width: 0;
      text-overflow: ellipsis;
      background: var(--pk-sheet);
    }
  `,
})
export class WorkspaceTeamPicker {
  readonly account = input<RemoteCloud | null>(null);
  readonly selectedTeam = input('');
  readonly compact = input(false);
  readonly selected = output<string>();
}
