import { Component, computed, inject, input, output, resource, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { PkIcon, PkNotice, PkRemoveTrigger } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { RemoteTeamInviteRequestSchema, type RemoteTeamInvite } from '@pi-kit/remote-protocol';
import { CloudConfirmation, CloudDialog, CloudNotices, CloudTextPipe } from '@pi-kit/remote-ui';
import { CloudInvitationsApi } from '@pi-kit/remote-teams/data';

@Component({
  selector: 'pk-team-invitations',
  templateUrl: './team-invitations.html',
  styleUrl: './team-invitations.css',
  imports: [CloudConfirmation, CloudDialog, CloudTextPipe, DatePipe, PkIcon, PkNotice, PkRemoveTrigger, TranslocoPipe],
})
export class TeamInvitations {
  readonly team = input.required<string>();
  readonly active = input(true);
  readonly refreshed = output();
  private readonly api = new CloudInvitationsApi();
  private readonly notices = inject(CloudNotices);
  protected readonly locale = inject(Language).locale;

  protected readonly editor = signal<'send' | RemoteTeamInvite | null>(null);
  protected readonly problem = signal<CloudMessage | null>(null);
  protected readonly status = signal<CloudMessage | null>(null);
  protected readonly busy = signal(false);
  protected readonly list = resource({
    params: () => (this.active() ? this.team() : undefined),
    loader: ({ params, abortSignal }) => this.api.list(params, abortSignal),
  });
  protected readonly pending = computed(() => {
    const response = this.list.hasValue() ? this.list.value() : null;
    return response?.invitations.filter(({ state }) => state === 'pending' || state === 'expired') ?? [];
  });
  protected readonly available = computed(() => this.list.hasValue() && this.list.value().available);

  protected open(editor: 'send' | RemoteTeamInvite): void {
    this.problem.set(null);
    this.status.set(null);
    this.editor.set(editor);
  }

  protected refresh(): void {
    this.list.reload();
    this.refreshed.emit();
  }

  protected close(): void {
    if (!this.busy()) this.editor.set(null);
  }

  protected async send(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    const values = new FormData(event.currentTarget);
    const invite = RemoteTeamInviteRequestSchema.safeParse({
      email: String(values.get('email') ?? '').trim(),
      role: values.get('role'),
    });
    if (!invite.success) {
      this.problem.set({ key: 'cloud.teams.invitations.problems.invalid' });
      return;
    }
    await this.change(() => this.api.send(this.team(), invite.data), {
      key: 'cloud.teams.invitations.sent',
      params: { email: invite.data.email },
    });
  }

  protected resend(invitation: RemoteTeamInvite): Promise<boolean> {
    return this.change(() => this.api.resend(this.team(), invitation.id), {
      key: 'cloud.teams.invitations.resent',
      params: { email: invitation.email },
    });
  }

  protected async revoke(invitation: RemoteTeamInvite): Promise<void> {
    if (await this.change(() => this.api.revoke(this.team(), invitation.id)))
      this.notices.show({ key: 'cloud.teams.invitations.revoked' });
  }

  protected inviteStatus(invite: RemoteTeamInvite): string {
    if (invite.state === 'expired') return 'cloud.teams.invitations.status.expired';
    if (invite.delivery === 'failed') return 'cloud.teams.invitations.status.emailFailed';
    if (invite.delivery === 'sending') return 'cloud.teams.invitations.status.sending';
    return 'cloud.teams.invitations.status.awaiting';
  }

  private async change(operation: () => Promise<void>, success: CloudMessage | null = null): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    this.problem.set(null);
    this.status.set(null);
    try {
      await operation();
      this.editor.set(null);
      this.status.set(success);
      return true;
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.teams.invitations.problems.update'));
      return false;
    } finally {
      this.busy.set(false);
      this.list.reload();
    }
  }
}
