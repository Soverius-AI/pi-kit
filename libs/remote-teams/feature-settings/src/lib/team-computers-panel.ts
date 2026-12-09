import { Component, computed, input, output } from '@angular/core';
import { PkIcon, PkRemoveTrigger } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteCloud, RemoteTeamDetail } from '@pi-kit/remote-protocol';
import type { ComputerRemoval } from '@pi-kit/remote-teams/data';
import { HostPolicy } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-team-computers-panel',
  imports: [PkIcon, PkRemoveTrigger, TranslocoPipe],
  styleUrl: './team-settings.css',
  template: `
    <section class="panel">
      <header class="settings-heading">
        <div>
          <h2>{{ 'cloud.teams.computers.enrolled' | transloco }}</h2>
          <p>{{ 'cloud.teams.computers.help' | transloco }}</p>
        </div>
        <button type="button" class="btn btn-sm btn-primary" (click)="addComputer.emit()">
          <pk-icon name="plus" /> {{ 'cloud.workspace.setup.title' | transloco }}
        </button>
      </header>
      <ul class="settings-list">
        @for (host of team().remotes; track host.id) {
          <li>
            <span class="row-title"><pk-icon name="monitor" /> {{ host.name }}</span>
            <small>{{ policyLabel(fleetPolicies().get(host.id) ?? host.policyState) | transloco }}</small>
            <pk-remove-trigger
              [label]="'cloud.teams.computers.removeNamed' | transloco: { name: host.name }"
              (pressed)="removalRequested.emit({ teamId: team().id, id: host.id, name: host.name })"
            />
          </li>
        } @empty {
          <li class="list-empty">{{ 'cloud.teams.computers.none' | transloco }}</li>
        }
      </ul>
    </section>
  `,
})
export class TeamComputersPanel {
  readonly team = input.required<RemoteTeamDetail>();
  readonly cloud = input.required<RemoteCloud>();
  readonly addComputer = output();
  readonly removalRequested = output<ComputerRemoval>();
  protected readonly policyLabel = HostPolicy.label;
  protected readonly fleetPolicies = computed(
    () =>
      new Map(
        this.cloud()
          .remotes.filter(({ teamId }) => teamId === this.team().id)
          .map(({ id, policyState }) => [id, policyState]),
      ),
  );
}
