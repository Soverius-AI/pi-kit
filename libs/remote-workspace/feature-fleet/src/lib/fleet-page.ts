import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { CloudAccountStore, TeamStore } from '@pi-kit/remote-teams/api';
import { CloudCompactLayout, CloudRoutes, type CloudSetupTarget } from '@pi-kit/remote-ui';
import type { WorkspaceLocation } from '@pi-kit/remote-workspace/data';
import { Fleet } from './fleet';

@Component({
  selector: 'pk-fleet-page',
  host: { style: 'display: contents' },
  imports: [Fleet, TranslocoPipe],
  template: `
    @if (accounts.account(); as account) {
      <section
        class="fleet-page"
        [attr.aria-labelledby]="compact() ? 'fleet-heading' : null"
        [attr.aria-label]="compact() ? null : ('cloud.common.fleet' | transloco)"
      >
        @if (compact()) {
          <div class="page-heading">
            <h1 id="fleet-heading">
              {{ (native ? 'cloud.common.computers' : 'cloud.common.fleet') | transloco }}
            </h1>
          </div>
        }
        @if (accounts.stale()) {
          <p class="notice" role="status">{{ 'cloud.workspace.fleet.stale' | transloco }}</p>
        }
        <pk-fleet
          [account]="account"
          (opened)="open($event)"
          (removeRequested)="teams.requestRemoval({ teamId: $event.teamId, id: $event.id, name: $event.name })"
          (addRequested)="setUp({ team: $event })"
          (setupRequested)="setUp($event)"
        />
      </section>
    }
  `,
  styles: `
    .fleet-page {
      display: grid;
      gap: var(--cloud-gap);
    }
  `,
})
export class FleetPage {
  private readonly router = inject(Router);
  protected readonly accounts = inject(CloudAccountStore);
  protected readonly teams = inject(TeamStore);
  protected readonly native = inject(CloudPlatform).native;
  protected readonly compact = inject(CloudCompactLayout).compact;

  protected open({ title, ...location }: WorkspaceLocation): void {
    void this.router.navigate(CloudRoutes.toWorkspace(location), { state: { title } });
  }

  protected setUp(target: CloudSetupTarget): void {
    void this.router.navigate(CloudRoutes.toSetup(target), { state: { returnTo: this.router.url } });
  }
}
