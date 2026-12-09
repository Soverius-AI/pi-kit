import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ACCOUNT_DELETION_SIGN_IN_WINDOW_MS,
  type AccountDeletionPreview,
  type AccountDeletionRequest,
  type AccountDeletionResult,
} from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { HostConnectionsService } from '../hosts/host-connections.service';
import { RemoteAccessService } from '../identity/access.service';
import { AccountRemovals } from '../identity/account-removals.service';
import { CloudAccountsService } from '../identity/cloud-accounts.service';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { TeamMembersService } from '../teams/team-members.service';
import { TeamsService } from '../teams/teams.service';

@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(RemoteAccessService) private readonly access: RemoteAccessService,
    @Inject(CloudAccountsService) private readonly accounts: CloudAccountsService,
    @Inject(AccountRemovals) private readonly removals: AccountRemovals,
    @Inject(TeamsService) private readonly teams: TeamsService,
    @Inject(TeamMembersService) private readonly members: TeamMembersService,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
  ) {}

  async preview(auth: CloudCredentials): Promise<AccountDeletionPreview> {
    const { subject, email, authenticatedAt } = this.principal.signedIn(auth);
    const { teams } = await this.teams.inventory(subject);
    const owned = await Promise.all(
      teams.filter(({ role }) => role === 'owner').map(({ id }) => this.teams.detail(id, subject)),
    );
    return {
      email,
      teams: owned.map(({ id, name, members, remotes }) => ({
        id,
        name,
        otherMembers: members.filter((member) => member.subject !== subject).length,
        computers: remotes.length,
      })),
      memberships: teams.length - owned.length,
      identity: (await this.removals.planned(subject)) ? 'deleted' : 'kept',
      signIn: this.recent(authenticatedAt) ? 'recent' : 'required',
    };
  }

  async delete(auth: CloudCredentials, confirmation: AccountDeletionRequest): Promise<AccountDeletionResult> {
    const { subject, email, authenticatedAt } = this.principal.signedIn(auth, true);
    if (!this.recent(authenticatedAt))
      throw CloudProblem.forbidden('identity.recent-sign-in-required', 'Sign in again to delete your account.');
    if (confirmation.email.toLowerCase() !== email)
      throw CloudProblem.badRequest(
        'identity.deletion-confirmation-invalid',
        'Enter the email address of this account to confirm.',
      );
    const planned = await this.removals.planned(subject);
    const removal = await this.accounts.remove(subject, confirmation.teams, planned);
    if (removal.outcome === 'changed')
      throw CloudProblem.conflict(
        'identity.deletion-changed',
        'Your teams changed. Review what will be deleted and confirm again.',
      );
    await this.access.revokeAccount(subject);
    if (removal.outcome === 'missing') throw CloudProblem.unauthorized('identity.session-required');
    for (const host of removal.hosts) this.connections.disconnect(host);
    for (const team of removal.teams) this.members.changed(team);
    for (const team of removal.left) this.members.changed(team, subject);
    this.logger.log({ action: 'account.deleted', teams: removal.teams, left: removal.left });
    if (!planned) return { identity: 'kept' };
    return { identity: (await this.removals.finish(subject)) ? 'deleted' : 'pending' };
  }

  private recent(authenticatedAt: number | undefined): boolean {
    return !!authenticatedAt && Date.now() - authenticatedAt <= ACCOUNT_DELETION_SIGN_IN_WINDOW_MS;
  }
}
