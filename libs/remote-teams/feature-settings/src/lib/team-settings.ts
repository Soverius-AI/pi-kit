import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, contentChild, input, model, output } from '@angular/core';
import { PkTabPanel, PkTabs } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteCloud, RemoteSkillInstall, RemoteTeamDetail } from '@pi-kit/remote-protocol';
import type { ComputerRemoval } from '@pi-kit/remote-teams/data';
import { TeamComputersPanel } from './team-computers-panel';
import { TeamGeneralPanel } from './team-general-panel';
import { TeamMembersPanel } from './team-members-panel';
import { TeamPolicyPanel } from './team-policy-panel';
import { TeamRunnersSlot, TeamUsageSlot, TeamWorkspaceCredentialsSlot } from './team-settings-slots';

@Component({
  selector: 'pk-team-settings',
  templateUrl: './team-settings.html',
  styleUrl: './team-settings.css',
  imports: [
    NgTemplateOutlet,
    PkTabPanel,
    PkTabs,
    TeamComputersPanel,
    TeamGeneralPanel,
    TeamMembersPanel,
    TeamPolicyPanel,
    TranslocoPipe,
  ],
})
export class TeamSettings {
  readonly team = input.required<RemoteTeamDetail>();
  readonly cloud = input.required<RemoteCloud>();
  readonly tab = model('');
  readonly requiredSkill = input<RemoteSkillInstall | null>(null);
  readonly requiredSkillOpened = output();
  readonly teamDeleted = output<string>();
  readonly remoteRemovalRequested = output<ComputerRemoval>();
  readonly addComputer = output();
  readonly computerSetup = output<{ host: string; only: 'models' | 'project' | 'skills' }>();
  protected readonly workspaceCredentials = contentChild.required(TeamWorkspaceCredentialsSlot);
  protected readonly runners = contentChild.required(TeamRunnersSlot);
  protected readonly usage = contentChild.required(TeamUsageSlot);
  protected readonly owner = computed(() => this.team().role === 'owner');

  protected showRequiredSkill(): void {
    this.tab.set('policy');
    this.requiredSkillOpened.emit();
  }
}
