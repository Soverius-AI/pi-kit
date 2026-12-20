import { Inject, Injectable } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { CloudDatabase } from '../database/cloud-database';
import { TeamAccess } from '../teams/team-access.service';
import { TeamAudit } from '../teams/team-audit.service';
import { TeamHosts } from '../teams/team-hosts.service';

type Grant = {
  id: string;
  team: string;
  actor: string;
  name: string;
  expiresAt: number;
  rejected?: boolean;
  claim?: { key: string; done: Promise<void> };
};

@Injectable()
export class HostEnrollmentService {
  private static readonly GRANT_LIFETIME = 30 * 60_000;
  private static readonly PENDING_PER_TEAM = 24;
  private static readonly PENDING = 1000;

  private readonly grants = new Map<string, Grant>();

  constructor(
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamHosts) private readonly hosts: TeamHosts,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  async issue(team: string, actor: string, name: string, renew?: string, mode?: 'desktop' | 'headless' | 'docker') {
    await this.access.requireOwnership(team, actor);
    return this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, team, actor);
      if (!renew) {
        const id = randomUUID();
        // Keep only the enrollment ID and the selected setup path, never a secret or device name.
        const action = mode ? 'host.setup-code.issued.' + mode : 'host.setup-code.issued';
        await this.audit.record(team, actor, action, id, tx);
        return this.grant(id, team, actor, name);
      }
      const connected = (await this.access.hostAccess(renew, actor))?.teamId === team;
      await this.audit.record(team, actor, 'host.setup-code.renewed', renew, tx);
      const [code, previous] = [...this.grants].find(([, grant]) => grant.id === renew) ?? [];
      const pending = previous?.team === team ? previous : undefined;
      if (connected || pending?.claim)
        throw CloudProblem.conflict('host.setup-code-used', 'This computer is already connected.');
      if (!code || !pending)
        throw CloudProblem.notFound('host.setup-code-unknown', 'This setup code can no longer be renewed.');
      this.grants.delete(code);
      return this.grant(renew, team, actor, name);
    });
  }

  async redeem(code: string, connectorKey: string): Promise<{ id: string }> {
    const grant = this.grants.get(Digest.sha256(code));
    if (!grant || grant.expiresAt <= Date.now()) {
      if (grant) await this.rejected(grant, 'expired');
      throw CloudProblem.unauthorized('host.setup-code-expired', 'The setup code expired.');
    }
    const key = Digest.sha256(connectorKey);
    if (!grant.claim) {
      const done = this.hosts.claim(grant.team, grant.actor, grant.name, grant.id, connectorKey);
      grant.claim = { key, done };
      void done.catch(() => {
        if (grant.claim?.done === done) grant.claim = undefined;
      });
    }
    const claim = grant.claim;
    if (claim.key !== key) throw CloudProblem.unauthorized('host.setup-code-used', 'The setup code was already used.');
    try {
      await claim.done;
    } catch (error) {
      await this.rejected(grant, 'failed');
      throw error;
    }
    if (!(await this.hosts.authenticate(grant.id, connectorKey))) throw CloudProblem.unauthorized('host.key-invalid');
    return { id: grant.id };
  }

  // Unknown codes have no team. Bound repeated failures for a known code to one audit entry.
  private async rejected(grant: Grant, reason: 'expired' | 'failed') {
    if (grant.rejected) return;
    grant.rejected = true;
    await this.audit.record(grant.team, grant.actor, 'host.setup-code.' + reason, grant.id).catch(() => undefined);
  }

  private grant(id: string, team: string, actor: string, name: string) {
    const now = Date.now();
    let pending = 0;
    for (const [hash, entry] of this.grants) {
      if (entry.expiresAt <= now) this.grants.delete(hash);
      else if (entry.team === team) pending++;
    }
    if (pending >= HostEnrollmentService.PENDING_PER_TEAM || this.grants.size >= HostEnrollmentService.PENDING)
      throw CloudProblem.unavailable(
        'host.setup-codes-exhausted',
        'Too many recent setup codes. Try again after a code expires.',
      );
    const code = randomBytes(32).toString('base64url');
    const expiresAt = now + HostEnrollmentService.GRANT_LIFETIME;
    this.grants.set(Digest.sha256(code), { id, team, actor, name, expiresAt });
    return { id, code, expiresAt };
  }
}
