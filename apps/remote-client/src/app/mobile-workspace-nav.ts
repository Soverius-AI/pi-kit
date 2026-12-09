import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, input, output, signal } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudDialog } from '@pi-kit/remote-ui';
import {
  LanguageSwitch,
  MobileAppLockSettings,
  MobileTour,
  NativeRemoteEntry,
} from '@pi-kit/remote-access/feature-entry';
import { MobileNotificationSettings } from '@pi-kit/remote-notifications/feature-settings';
import { TeamRoles } from '@pi-kit/remote-teams/data';
import { WorkspaceTeamPicker } from './workspace-team-picker';
import { ShellPages, type ShellPage } from './shell-pages';

@Component({
  selector: 'pk-mobile-workspace-nav',
  imports: [
    CloudDialog,
    TranslocoPipe,
    MobileAppLockSettings,
    MobileNotificationSettings,
    MobileTour,
    NativeRemoteEntry,
    NgTemplateOutlet,
    PkIcon,
    WorkspaceTeamPicker,
    LanguageSwitch,
  ],
  templateUrl: './mobile-workspace-nav.html',
  styleUrl: './mobile-workspace-nav.css',
})
export class MobileWorkspaceNav {
  readonly account = input<RemoteCloud | null>(null);
  readonly native = input(false);
  readonly selectedTeam = input('');
  readonly page = input.required<ShellPage>();
  readonly hasTeam = input(false);
  readonly securityUrl = input<string | null | undefined>();
  readonly paired = input(false);
  readonly signingOut = input(false);
  readonly pageSelected = output<ShellPage>();
  readonly teamSelected = output<string>();
  readonly accountAction = output<'create' | 'cloud'>();
  readonly enrollmentRequested = output();
  readonly signOut = output();

  protected readonly tabs = ShellPages.links;
  protected readonly roleKeys = TeamRoles.keys;
  protected readonly menu = signal<'account' | 'tour' | 'notifications' | 'app-lock' | null>(null);
  protected readonly team = computed(() => this.account()?.teams.find(({ id }) => id === this.selectedTeam()));
  protected readonly initial = computed(() => Array.from(this.team()?.name.trim() ?? '')[0]?.toUpperCase() ?? '');
  protected readonly computers = computed(() => {
    const remotes = this.account()?.remotes.filter(({ teamId }) => teamId === this.selectedTeam()) ?? [];
    return { total: remotes.length, online: remotes.filter(({ connected }) => connected).length };
  });

  protected chooseTeam(id: string): void {
    this.menu.set(null);
    this.teamSelected.emit(id);
  }

  protected openPage(page: ShellPage): void {
    this.menu.set(null);
    this.pageSelected.emit(page);
  }

  protected connectComputer(): void {
    this.menu.set(null);
    this.enrollmentRequested.emit();
  }

  protected openAccount(action: 'create' | 'cloud'): void {
    this.menu.set(null);
    this.accountAction.emit(action);
  }

  protected disconnect(): void {
    this.menu.set(null);
    this.signOut.emit();
  }
}
