import { Component, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { CloudAccountStore } from '@pi-kit/remote-teams/api';
import { CloudCompactLayout, CloudRoutes } from '@pi-kit/remote-ui';
import type { WorkspaceLocation } from '@pi-kit/remote-workspace/data';
import { SessionActivity } from './session-activity';

@Component({
  selector: 'pk-session-activity-page',
  host: { style: 'display: contents' },
  imports: [SessionActivity],
  template: `
    @if (accounts.account(); as account) {
      <pk-session-activity
        [account]="account"
        [team]="team() ?? ''"
        (teamChange)="filter($event)"
        [compact]="compact()"
        (opened)="open($event)"
      />
    }
  `,
})
export class SessionActivityPage {
  private readonly router = inject(Router);
  protected readonly accounts = inject(CloudAccountStore);
  protected readonly compact = inject(CloudCompactLayout).compact;
  readonly team = input<string>();

  protected filter(team: string): void {
    void this.router.navigate([], { queryParams: { team: team || null }, replaceUrl: true });
  }

  protected open({ title, ...location }: WorkspaceLocation): void {
    void this.router.navigate(CloudRoutes.toWorkspace(location), { state: { title } });
  }
}
