import { Component, computed, inject, input } from '@angular/core';
import { PkNotice, PkRemoveTrigger } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { RemoteMemberRoleSchema, type RemoteCloud, type RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { TeamRoles, TeamStore } from '@pi-kit/remote-teams/data';
import { TeamInvitations } from '@pi-kit/remote-teams/feature-invitations';
import { CloudConfirmation, CloudDialog, CloudNotices, CloudTextPipe } from '@pi-kit/remote-ui';
import { TeamEditor } from './team-editor';

type Member = RemoteTeamDetail['members'][number];
type MemberEditor = { kind: 'role' | 'move' | 'remove'; member: Member } | { kind: 'owner' };

@Component({
  selector: 'pk-team-members-panel',
  imports: [CloudConfirmation, CloudDialog, CloudTextPipe, PkNotice, PkRemoveTrigger, TeamInvitations, TranslocoPipe],
  templateUrl: './team-members-panel.html',
  styleUrl: './team-settings.css',
})
export class TeamMembersPanel {
  readonly team = input.required<RemoteTeamDetail>();
  readonly cloud = input.required<RemoteCloud>();
  readonly active = input(false);
  private readonly language = inject(Language);
  private readonly notices = inject(CloudNotices);
  protected readonly store = inject(TeamStore);
  protected readonly editor = new TeamEditor<MemberEditor>();
  protected readonly roleKeys = TeamRoles.keys;
  protected readonly destinations = computed(() =>
    this.cloud().teams.filter((candidate) => candidate.role === 'owner' && candidate.id !== this.team().id),
  );
  protected readonly successors = computed(() => this.team().members.filter(({ role }) => role !== 'owner'));

  protected memberName(member: Member): string {
    return member.name || member.email || this.language.t('cloud.teams.members.existing');
  }

  protected saveRole(event: SubmitEvent, member: Member): void {
    const fields = TeamEditor.fields(event);
    const role = RemoteMemberRoleSchema.safeParse(fields ? TeamEditor.text(fields, 'role') : undefined);
    if (role.success) void this.editor.save(() => this.store.saveMember(member.subject, role.data));
  }

  protected move(event: SubmitEvent, member: Member): void {
    const fields = TeamEditor.fields(event);
    if (!fields) return;
    const role = RemoteMemberRoleSchema.safeParse(TeamEditor.text(fields, 'role'));
    const destination = TeamEditor.text(fields, 'destination');
    if (role.success) void this.editor.save(() => this.store.moveMember(member.subject, role.data, destination));
  }

  protected transfer(event: SubmitEvent): void {
    const fields = TeamEditor.fields(event);
    if (!fields) return;
    const subject = TeamEditor.text(fields, 'subject');
    if (subject && fields.has('confirm')) void this.editor.save(() => this.store.transferOwnership(subject));
  }

  protected async remove(member: Member): Promise<void> {
    const name = this.memberName(member);
    if (await this.editor.save(() => this.store.removeMember(member.subject)))
      this.notices.show({ key: 'cloud.teams.members.removed', params: { name } });
  }
}
