import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { WorkspaceRepositoryTokenInput } from '@pi-kit/remote-protocol';
import { CloudConfig } from '../app/cloud-config';
import { CloudProblem } from '../app/cloud-problem';
import { CloudDatabase } from '../database/cloud-database';
import { TeamAccess } from '../teams/team-access.service';
import { TeamAudit } from '../teams/team-audit.service';
import { TeamPolicyService } from '../teams/team-policy.service';
import { TeamVaultService, type TeamVault } from '../teams/team-vault.service';
import { GitCredentialRepository } from './git-credential.repository';

@Injectable()
export class GitCredentialsService implements OnModuleInit {
  private readonly origin: string | undefined;

  constructor(
    @Inject(GitCredentialRepository) private readonly credentials: GitCredentialRepository,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(TeamVaultService) private readonly vault: TeamVaultService,
    @Inject(TeamPolicyService) private readonly policies: TeamPolicyService,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
    @Inject(CloudConfig) config: CloudConfig,
  ) {
    this.origin = config.workspaceGitOrigin;
  }

  static scope(origin: string, repository: string): string {
    return `workspace.checkout:${origin}/${repository}.git`;
  }

  onModuleInit(): void {
    this.policies.registerRewrap((tx, team, vault) =>
      this.credentials.rewrap(tx, team, ({ origin, repository, encrypted }) => {
        try {
          return vault.rewrap(team, GitCredentialsService.scope(origin, repository), encrypted);
        } catch {
          throw CloudProblem.unavailable(
            'credential.vault-keys-missing',
            'Retain the previous encryption keys before rotating credentials.',
          );
        }
      }),
    );
  }

  gitOrigin(): string {
    if (!this.origin)
      throw CloudProblem.unavailable('credential.origin-invalid', 'The Cloud checkout GitHub origin is invalid.');
    return this.origin;
  }

  async list(team: string, actor: string) {
    await this.access.requireOwnership(team, actor);
    return this.credentials.list(team);
  }

  async save(team: string, actor: string, { repository, token }: WorkspaceRepositoryTokenInput): Promise<void> {
    await this.access.requireOwnership(team, actor);
    const origin = this.gitOrigin();
    const encrypted = this.requireVault().seal(team, GitCredentialsService.scope(origin, repository), token);
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, actor);
      await this.credentials.save(tx, team, { repository, origin, encrypted });
      await this.audit.record(team, actor, 'workspace.git-token.saved', repository, tx);
    });
  }

  async discard(team: string, actor: string, repository: string): Promise<void> {
    await this.access.requireOwnership(team, actor);
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, actor);
      if (await this.credentials.remove(tx, team, repository))
        await this.audit.record(team, actor, 'workspace.git-token.removed', repository, tx);
    });
  }

  async checkoutToken(team: string, actor: string, repository: string, origin: string): Promise<string> {
    if (origin !== this.gitOrigin())
      throw CloudProblem.conflict('credential.origin-mismatch', 'This workspace uses a different GitHub origin.');
    const membership = await this.access.membership(team, actor);
    const encrypted =
      membership?.role === 'owner' ? await this.credentials.find(team, { repository, origin }) : undefined;
    if (!encrypted)
      throw CloudProblem.conflict(
        'credential.token-missing',
        'Save a checkout token for this exact repository in Team settings.',
      );
    const vault = this.requireVault();
    try {
      return vault.open(team, GitCredentialsService.scope(origin, repository), encrypted);
    } catch {
      throw CloudProblem.unavailable('credential.token-unavailable', 'The saved repository token is unavailable.');
    }
  }

  private requireVault(): TeamVault {
    return this.vault.require('credential.vault-unconfigured', 'The Cloud team key vault is not configured.');
  }
}
