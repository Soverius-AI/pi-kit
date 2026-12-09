import { Component, computed, input, output, signal } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';
import { LanguageSwitch } from '@pi-kit/remote-access/feature-entry';
import { CloudDialog } from '@pi-kit/remote-ui';
import { WorkspaceTeamPicker } from './workspace-team-picker';
import { ShellPages, type ShellPage } from './shell-pages';

@Component({
  selector: 'pk-desktop-workspace-nav',
  imports: [CloudDialog, PkIcon, WorkspaceTeamPicker, LanguageSwitch, TranslocoPipe],
  templateUrl: './desktop-workspace-nav.html',
  styleUrl: './desktop-workspace-nav.css',
})
export class DesktopWorkspaceNav {
  protected readonly links = ShellPages.links;
  readonly account = input<RemoteCloud | null>(null);
  readonly selectedTeam = input('');
  readonly page = input.required<ShellPage>();
  readonly hasTeam = input(false);
  readonly securityUrl = input<string | null | undefined>();
  readonly paired = input(false);
  readonly signingOut = input(false);
  readonly collapsed = input(false);
  readonly toggleLabel = input('');
  readonly toggleHint = input('');
  readonly toggled = output();
  readonly pageSelected = output<ShellPage>();
  readonly teamSelected = output<string>();
  readonly createTeam = output();
  readonly signOut = output();
  protected readonly menu = signal(false);
  protected readonly initial = computed(() => {
    const team = this.account()?.teams.find(({ id }) => id === this.selectedTeam());
    return Array.from(team?.name.trim() ?? '')[0]?.toUpperCase() ?? '';
  });

  protected chooseTeam(team: string): void {
    this.menu.set(false);
    this.teamSelected.emit(team);
  }
}
