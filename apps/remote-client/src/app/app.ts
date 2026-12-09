import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { RemoteAccessStore } from '@pi-kit/remote-access/data';
import { NativeRemoteEntry, PairDeviceDialog } from '@pi-kit/remote-access/feature-entry';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { CloudAccountStore, TeamInvitationStore, TeamRoles, TeamStore } from '@pi-kit/remote-teams/data';
import { ComputerRemovalDialog, CreateTeamDialog, JoinTeamDialog } from '@pi-kit/remote-teams/feature-account';
import { CloudCompactLayout, CloudHeader, CloudNotices, CloudShortcut, CloudTextPipe } from '@pi-kit/remote-ui';
import { WorkspaceView } from '@pi-kit/remote-workspace/data';
import { AccountDialogs } from './account-dialogs';
import { DesktopWorkspaceNav } from './desktop-workspace-nav';
import { MobileWorkspaceNav } from './mobile-workspace-nav';
import { NativeCloudDialog } from './native-cloud-dialog';
import { CloudNavigation } from './routing/cloud-navigation';
import { ShellLayout } from './shell-layout';

@Component({
  selector: 'pk-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
  hostDirectives: [CloudCompactLayout],
  host: { '(window:keydown)': 'onKey($event)' },
  imports: [
    NgTemplateOutlet,
    RouterOutlet,
    CloudTextPipe,
    TranslocoPipe,
    ComputerRemovalDialog,
    CreateTeamDialog,
    JoinTeamDialog,
    MobileWorkspaceNav,
    DesktopWorkspaceNav,
    NativeCloudDialog,
    NativeRemoteEntry,
    PairDeviceDialog,
    PkIcon,
    PkNotice,
  ],
})
export class App {
  private static readonly icons = {
    fleet: 'monitor',
    workspace: 'sidebar',
    settings: 'settings',
    activity: 'comment',
    account: 'user',
  } as const;
  private readonly language = inject(Language);
  private readonly view = inject(WorkspaceView);
  protected readonly layout = inject(ShellLayout);
  protected readonly header = inject(CloudHeader);
  protected readonly focused = this.view.focused;
  protected readonly sidebarKeys = CloudShortcut.sidebar.label();
  protected readonly navigation = inject(CloudNavigation);
  protected readonly access = inject(RemoteAccessStore);
  protected readonly accounts = inject(CloudAccountStore);
  protected readonly teams = inject(TeamStore);
  protected readonly invitations = inject(TeamInvitationStore);
  protected readonly notices = inject(CloudNotices);
  protected readonly dialogs = inject(AccountDialogs);
  protected readonly roleKeys = TeamRoles.keys;
  protected readonly native = inject(CloudPlatform).native;
  protected readonly compact = inject(CloudCompactLayout).compact;

  protected readonly page = computed(() => {
    const page = this.navigation.place().page;
    return page === 'entry' ? null : page;
  });
  protected readonly console = computed(() => !!this.access.connection() && !!this.page());
  protected readonly pageIcon = computed(() => App.icons[this.page() ?? 'workspace']);
  protected readonly selectedTeam = computed(() => this.navigation.place().team || this.teams.selected());
  protected readonly currentTeam = computed(() => {
    const team = this.teams.team();
    return team && team.id === this.selectedTeam() ? team : null;
  });
  protected readonly host = computed(() => (this.page() === 'workspace' ? this.view.computer() : ''));
  protected readonly activeRemoteName = computed(
    () =>
      this.currentTeam()?.remotes.find(({ id }) => id === this.host())?.name ??
      this.language.t('cloud.common.personalComputer'),
  );
  protected readonly securityUrl = computed(() =>
    this.access.connection()?.mode === 'browser' ? this.access.accountSecurityUrl() : null,
  );

  protected openAccountDialog(dialog: 'create' | 'cloud'): void {
    this.dialogs.show(dialog, dialog === 'cloud' && !!this.invitations.mobile());
  }

  protected startRemoteSetup(): void {
    const team = this.currentTeam();
    if (team?.role === 'owner') this.navigation.setUp(team.id);
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.compact() || !this.console()) return;
    if (CloudShortcut.focus.matches(event) && this.view.canFocus()) {
      event.preventDefault();
      this.view.toggleFocus();
    } else if (CloudShortcut.sidebar.matches(event) && !this.focused()) {
      event.preventDefault();
      this.layout.toggle();
    }
  }

  protected closeAccountDialog(): void {
    if (this.dialogs.open() !== 'pair' || !this.access.connecting()) this.dialogs.close();
  }
}
