import { Inject, Injectable } from '@nestjs/common';
import type { RemoteTeamRole } from '@pi-kit/remote-protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { TeamAccess } from './team-access.service';
import { TeamAudit } from './team-audit.service';
import { TeamHostRepository } from './team-host.repository';

@Injectable()
export class TeamHosts {
  constructor(
    @Inject(TeamHostRepository) private readonly hosts: TeamHostRepository,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  authenticate(id: string, key: string) {
    return this.hosts.hostWithKey(id, Digest.sha256(key));
  }

  exists(id: string): Promise<boolean> {
    return this.hosts.hostExists(id);
  }

  recipients(hostIds: readonly string[], roles: RemoteTeamRole[]) {
    return this.hosts.hostRecipients(hostIds, roles);
  }

  async enroll(teamId: string, actor: string, name: string) {
    const id = randomUUID();
    const connectorKey = randomBytes(32).toString('base64url');
    await this.claim(teamId, actor, name, id, connectorKey);
    return { id, connectorKey };
  }

  async claim(teamId: string, actor: string, name: string, id: string, key: string): Promise<void> {
    await this.access.requireOwnership(teamId, actor);
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, actor);
      await this.hosts.insertHost(tx, { id, teamId, name, keyDigest: Digest.sha256(key) });
      await this.audit.record(teamId, actor, 'host.enrolled', id, tx);
    });
  }

  async revoke(teamId: string, actor: string, id: string): Promise<boolean> {
    await this.access.requireOwnership(teamId, actor);
    return this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, actor);
      if (!(await this.hosts.deleteHost(tx, id, teamId))) return false;
      await this.audit.record(teamId, actor, 'host.revoked', id, tx);
      return true;
    });
  }

  async policyFor(id: string, key: string) {
    const policy = await this.hosts.policyForHost(id, Digest.sha256(key));
    if (!policy) throw CloudProblem.unauthorized('host.key-invalid');
    return policy;
  }

  async confirmPolicy(
    id: string,
    key: string,
    revision: number,
    skillsInstalled = false,
    localSkills = false,
  ): Promise<void> {
    const current = await this.policyFor(id, key);
    if (
      current.revision !== revision ||
      !(await this.hosts.confirmHostPolicy(id, Digest.sha256(key), revision, skillsInstalled, localSkills))
    )
      throw CloudProblem.conflict('host.policy-changed', 'The host policy changed. Fetch it again before confirming.');
  }

  async archiveFor(id: string, keyDigest: string): Promise<{ team: string; enabled: boolean }> {
    const archive = await this.hosts.archiveForHost(id, keyDigest);
    if (!archive) throw CloudProblem.unauthorized('host.key-invalid');
    return archive;
  }

  lockArchiving(tx: CloudTransaction, id: string, teamId: string, keyDigest: string): Promise<string | undefined> {
    return this.hosts.lockArchivingHost(tx, id, teamId, keyDigest);
  }
}
