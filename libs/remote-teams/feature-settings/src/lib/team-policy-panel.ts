import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, output, type TemplateRef } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteCloud, RemoteSkillInstall, RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { TeamStore } from '@pi-kit/remote-teams/data';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';
import { TeamEditor } from './team-editor';
import { TeamProviderKeys } from './team-provider-keys';
import { TeamSessionArchive } from './team-session-archive';
import { TeamSkills } from './team-skills';

@Component({
  selector: 'pk-team-policy-panel',
  imports: [
    CloudDialog,
    CloudTextPipe,
    NgTemplateOutlet,
    PkIcon,
    TeamProviderKeys,
    TeamSessionArchive,
    TeamSkills,
    TranslocoPipe,
  ],
  templateUrl: './team-policy-panel.html',
  styleUrl: './team-settings.css',
})
export class TeamPolicyPanel {
  readonly team = input.required<RemoteTeamDetail>();
  readonly cloud = input.required<RemoteCloud>();
  readonly active = input(false);
  readonly credentials = input.required<TemplateRef<void>>();
  readonly requiredSkill = input<RemoteSkillInstall | null>(null);
  readonly requiredSkillOpened = output();
  readonly computerSetup = output<{ host: string; only: 'models' | 'project' | 'skills' }>();
  private readonly store = inject(TeamStore);
  protected readonly editor = new TeamEditor<'policy'>();
  protected readonly owner = computed(() => this.team().role === 'owner');
  protected readonly configurableWorkspaces = computed(() =>
    this.cloud().remotes.filter(
      (remote) =>
        remote.teamId === this.team().id && remote.connected && remote.canControl && remote.workspace?.canConfigure,
    ),
  );

  protected save(event: SubmitEvent): void {
    const fields = TeamEditor.fields(event);
    if (!fields) return;
    void this.editor.save(() =>
      this.store.setHostPolicy({
        roomsDisabled: fields.has('rooms-disabled'),
        attendantDisabled: fields.has('attendant-disabled'),
        ...(fields.has('direct-access-locked') ? { directAccessLocked: true } : {}),
        ...(fields.has('acp-allowed') ? { acpAllowed: true } : {}),
        ...(fields.has('local-models-allowed') ? {} : { localModelsDisabled: true }),
      }),
    );
  }
}
