import { Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { TranslocoPipe } from '@pi-kit/i18n';
import { RemoteSkillInstallSchema } from '@pi-kit/remote-protocol';
import { RunnerSettings } from '@pi-kit/remote-runners/feature-runners';
import { CloudAccountStore, TeamStore } from '@pi-kit/remote-teams/data';
import {
  TeamRunnersSlot,
  TeamSettings,
  TeamUsageSlot,
  TeamWorkspaceCredentialsSlot,
} from '@pi-kit/remote-teams/feature-settings';
import { CloudCompactLayout, CloudNotices, CloudRoutes } from '@pi-kit/remote-ui';
import { TeamUsage } from '@pi-kit/remote-usage/feature-usage';
import type { ComputerExtension } from '@pi-kit/remote-workspace/data';
import { WorkspaceCredentials } from '@pi-kit/remote-workspace/feature-setup';

@Component({
  selector: 'pk-team-settings-page',
  host: { style: 'display: contents' },
  imports: [
    RunnerSettings,
    TeamRunnersSlot,
    TeamSettings,
    TeamUsage,
    TeamUsageSlot,
    TeamWorkspaceCredentialsSlot,
    TranslocoPipe,
    WorkspaceCredentials,
  ],
  template: `
    @let account = accounts.account();
    @let detail = current();
    @if (detail && account) {
      @if (compact()) {
        <div class="page-heading">
          <div>
            <h1>{{ 'cloud.teams.settings.heading' | transloco }}</h1>
            <p>{{ 'cloud.teams.settings.help' | transloco: { team: detail.name } }}</p>
          </div>
        </div>
      }
      <pk-team-settings
        [team]="detail"
        [cloud]="account"
        [tab]="tab() ?? ''"
        (tabChange)="openTab($event)"
        [requiredSkill]="requiredSkill()"
        (requiredSkillOpened)="requiredSkill.set(null)"
        (remoteRemovalRequested)="teams.requestRemoval($event)"
        (teamDeleted)="leave($event)"
        (addComputer)="setUp()"
        (computerSetup)="setUp($event.host, $event.only)"
      >
        <ng-template pkTeamWorkspaceCredentials>
          <pk-workspace-credentials [teamId]="detail.id" />
        </ng-template>
        <ng-template pkTeamRunners let-active>
          <pk-runner-settings [team]="detail" [active]="active" />
        </ng-template>
        <ng-template pkTeamUsage let-active>
          <pk-team-usage [team]="detail" [active]="active" />
        </ng-template>
      </pk-team-settings>
    } @else if (!teams.error()) {
      <p class="notice" role="status">{{ 'cloud.teams.settings.loading' | transloco }}</p>
    }
  `,
})
export class TeamSettingsPage {
  private readonly router = inject(Router);
  private readonly notices = inject(CloudNotices);
  protected readonly accounts = inject(CloudAccountStore);
  protected readonly teams = inject(TeamStore);
  protected readonly compact = inject(CloudCompactLayout).compact;
  readonly team = input.required<string>();
  readonly tab = input<string>();
  protected readonly current = computed(() => {
    const team = this.teams.team();
    return team?.id === this.team() ? team : null;
  });
  protected readonly requiredSkill = signal(
    RemoteSkillInstallSchema.safeParse(CloudRoutes.state('requiredSkill')).data ?? null,
  );

  protected openTab(tab: string): void {
    if (tab !== (this.tab() ?? ''))
      void this.router.navigate(CloudRoutes.toSettings(this.team(), tab), { replaceUrl: !this.tab() });
  }

  protected setUp(host?: string, only?: ComputerExtension): void {
    void this.router.navigate(CloudRoutes.toSetup({ team: this.team(), host, only }), {
      state: { returnTo: this.router.url },
    });
  }

  protected leave(name: string): void {
    void this.router
      .navigate(this.accounts.account()?.teams.length ? CloudRoutes.toFleet() : CloudRoutes.toWorkspace())
      .then(() => this.notices.show({ key: 'cloud.teams.settings.deleted', params: { name } }));
    void this.accounts.refresh();
  }
}
