import { Component, computed, effect, inject, input, output, untracked } from '@angular/core';
import { PkIcon, PkRemoveTrigger } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { RemoteSkillInstallSchema, type RemoteSkillInstall, type RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { TeamStore } from '@pi-kit/remote-teams/data';
import { CloudConfirmation, CloudDialog, CloudNotices, CloudTextPipe } from '@pi-kit/remote-ui';
import { TeamEditor } from './team-editor';

type SkillEditor =
  | { kind: 'local' }
  | { kind: 'install'; name?: string; install?: RemoteSkillInstall }
  | { kind: 'remove'; install: RemoteSkillInstall };

@Component({
  selector: 'pk-team-skills',
  imports: [CloudConfirmation, CloudDialog, CloudTextPipe, PkIcon, PkRemoveTrigger, TranslocoPipe],
  templateUrl: './team-skills.html',
  styleUrl: './team-settings.css',
})
export class TeamSkills {
  readonly team = input.required<RemoteTeamDetail>();
  readonly requiredSkill = input<RemoteSkillInstall | null>(null);
  readonly requiredSkillOpened = output();
  private readonly store = inject(TeamStore);
  private readonly notices = inject(CloudNotices);
  protected readonly editor = new TeamEditor<SkillEditor>();
  protected readonly owner = computed(() => this.team().role === 'owner');
  protected readonly installs = computed(() => new Map(this.team().skillInstalls.map((skill) => [skill.name, skill])));
  protected readonly localNames = computed(() =>
    this.team().requiredSkills.filter((name) => !this.installs().has(name)),
  );

  constructor() {
    effect(() => {
      const install = this.requiredSkill();
      if (!install || !this.owner()) return;
      untracked(() => {
        this.editor.show({ kind: 'install', install });
        this.requiredSkillOpened.emit();
      });
    });
  }

  protected saveInstall(event: SubmitEvent): void {
    const fields = TeamEditor.fields(event);
    if (!fields) return;
    const install = RemoteSkillInstallSchema.safeParse({
      name: TeamEditor.text(fields, 'name'),
      source: TeamEditor.text(fields, 'source'),
      commit: TeamEditor.text(fields, 'commit'),
    });
    if (install.success) void this.editor.save(() => this.store.saveSkillInstall(install.data));
    else this.editor.refuse('cloud.teams.skills.invalid');
  }

  protected saveLocal(event: SubmitEvent): void {
    const fields = TeamEditor.fields(event);
    if (!fields) return;
    const names = TeamEditor.text(fields, 'skills')
      .split(/[,\n]+/)
      .map((name) => name.trim())
      .filter(Boolean);
    void this.editor.save(() => this.store.replaceSkills(names));
  }

  protected async remove(install: RemoteSkillInstall): Promise<void> {
    if (await this.editor.save(() => this.store.removeSkillInstall(install.name)))
      this.notices.show({ key: 'cloud.teams.skills.removed', params: { name: install.name } });
  }
}
