import { CloudConfig } from '../app/cloud-config';
import type { CloudDatabase } from '../database/cloud-database';
import { CloudAccountsRepository } from '../identity/cloud-accounts.repository';
import { CloudAccountsService } from '../identity/cloud-accounts.service';
import { TeamAccess } from './team-access.service';
import { TeamAuditRepository } from './team-audit.repository';
import { TeamAudit } from './team-audit.service';
import { TeamHostRepository } from './team-host.repository';
import { TeamHosts } from './team-hosts.service';
import { TeamMembership } from './team-membership.service';
import { TeamPolicyRepository } from './team-policy.repository';
import { TeamPolicyService } from './team-policy.service';
import { TeamVaultService } from './team-vault.service';
import { TeamRepository } from './team.repository';

export class TeamsFixture {
  readonly repository: TeamRepository;
  readonly hostRepository: TeamHostRepository;
  readonly policyRepository: TeamPolicyRepository;
  readonly auditRepository: TeamAuditRepository;
  readonly accounts: CloudAccountsService;
  readonly access: TeamAccess;
  readonly audit: TeamAudit;
  readonly vault: TeamVaultService;
  readonly membership: TeamMembership;
  readonly hosts: TeamHosts;
  readonly policies: TeamPolicyService;

  constructor(
    readonly database: CloudDatabase,
    config = new CloudConfig(),
  ) {
    this.repository = new TeamRepository(database);
    this.hostRepository = new TeamHostRepository(database);
    this.policyRepository = new TeamPolicyRepository(database);
    this.auditRepository = new TeamAuditRepository(database);
    this.accounts = new CloudAccountsService(new CloudAccountsRepository(database));
    this.access = new TeamAccess(this.repository, this.hostRepository);
    this.audit = new TeamAudit(database);
    this.vault = new TeamVaultService(config);
    this.membership = new TeamMembership(this.repository, this.access, this.audit, this.accounts, database);
    this.hosts = new TeamHosts(this.hostRepository, this.access, this.audit, database);
    this.policies = new TeamPolicyService(this.policyRepository, this.access, this.audit, this.vault, database);
  }
}
