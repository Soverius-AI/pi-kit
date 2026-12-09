import { Component, inject, input } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudAccountStore, TeamStore } from '@pi-kit/remote-teams/data';
import { TeamOnboarding } from '@pi-kit/remote-teams/feature-account';
import { CloudCompactLayout } from '@pi-kit/remote-ui';
import { WorkspaceView } from '@pi-kit/remote-workspace/data';
import { WorkspacePage } from '@pi-kit/remote-workspace/feature-thread';
import { AccountDialogs } from '../account-dialogs';

@Component({
  selector: 'pk-personal-workspace-page',
  host: { style: 'display: contents' },
  imports: [TeamOnboarding, TranslocoPipe, WorkspacePage],
  template: `
    @let account = accounts.account();
    @if (account && !account.teams.length && !view.focused()) {
      <pk-team-onboarding
        [heading]="'cloud.teams.onboarding.heading' | transloco"
        [help]="
          (account.canCreateTeam ? 'cloud.teams.onboarding.createOrJoin' : 'cloud.teams.onboarding.joinOnly')
            | transloco
        "
        [label]="'cloud.teams.onboarding.label' | transloco"
        [canCreate]="account.canCreateTeam"
        [compact]="compact()"
        [createHeading]="'cloud.teams.onboarding.firstTeam' | transloco"
        [createHelp]="'cloud.teams.onboarding.firstTeamHelp' | transloco"
        [createAction]="'cloud.teams.create.heading' | transloco"
        [joinHeading]="'cloud.teams.join.joinATeam' | transloco"
        [joinHelp]="'cloud.teams.onboarding.joinHelp' | transloco"
        [joinAction]="'cloud.teams.onboarding.useLink' | transloco"
        (create)="dialogs.show('create')"
        (join)="dialogs.show('join')"
      />
    }
    <pk-workspace-page [session]="session()" />
  `,
})
export class PersonalWorkspacePage {
  protected readonly accounts = inject(CloudAccountStore);
  protected readonly dialogs = inject(AccountDialogs);
  protected readonly view = inject(WorkspaceView);
  protected readonly compact = inject(CloudCompactLayout).compact;
  readonly session = input<string>();

  constructor() {
    inject(TeamStore).close();
  }
}
