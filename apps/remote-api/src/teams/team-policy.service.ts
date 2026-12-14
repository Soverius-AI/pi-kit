import { Inject, Injectable } from '@nestjs/common';
import type { RemoteHostPolicy, RemoteTeamPolicy } from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { SkillPolicy, type SkillPolicyChange } from './skill-policy';
import { TeamAccess } from './team-access.service';
import { TeamAudit } from './team-audit.service';
import type { TeamVault } from './team-vault';
import { TeamVaultService } from './team-vault.service';
import { TeamPolicyRepository, type SealedKey } from './team-policy.repository';

export type VaultRewrap = (tx: CloudTransaction, teamId: string, vault: TeamVault) => Promise<number>;

@Injectable()
export class TeamPolicyService {
  private readonly rewraps: VaultRewrap[] = [];

  constructor(
    @Inject(TeamPolicyRepository) private readonly settings: TeamPolicyRepository,
    @Inject(TeamAccess) private readonly access: TeamAccess,
    @Inject(TeamAudit) private readonly audit: TeamAudit,
    @Inject(TeamVaultService) private readonly vault: TeamVaultService,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  registerRewrap(rewrap: VaultRewrap): void {
    this.rewraps.push(rewrap);
  }

  async get(teamId: string, tx?: CloudTransaction, host?: string): Promise<RemoteTeamPolicy> {
    const { requiredSkills, skillInstalls, keys, workspaceReady, acpAllowed } = await this.settings.runPolicy(
      teamId,
      tx,
      host,
    );
    if (host && skillInstalls.length && !workspaceReady)
      throw CloudProblem.conflict(
        'host.skills-unconfirmed',
        'This workspace has not confirmed the current team skill installations.',
      );
    const skills = {
      ...(host && acpAllowed && workspaceReady && !requiredSkills.length && !skillInstalls.length
        ? { acpAllowed: true as const }
        : {}),
      requiredSkills,
      ...(skillInstalls.length ? { skillInstalls } : {}),
    };
    if (!keys.length) return { ...skills, keys: {} };
    const vault = this.requireVault();
    try {
      return {
        ...skills,
        keys: Object.fromEntries(
          keys.map(({ provider, encrypted }) => [provider, vault.open(teamId, provider, encrypted)]),
        ),
      };
    } catch {
      throw CloudProblem.unavailable('team.keys-unavailable', 'The team provider credentials are unavailable.');
    }
  }

  async changeSkills(teamId: string, actor: string, change: SkillPolicyChange): Promise<'saved' | 'limit'> {
    return this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, actor);
      const next = SkillPolicy.change(await this.settings.skillPolicy(teamId, tx), change);
      if (next === 'limit') return 'limit';
      if (next === 'unchanged') return 'saved';
      if (await this.settings.saveSkills(tx, teamId, next.requiredSkills, next.skillInstalls))
        await this.audit.record(teamId, actor, next.action, next.target ?? teamId, tx);
      return 'saved';
    });
  }

  async setHostPolicy(teamId: string, actor: string, policy: RemoteHostPolicy): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, actor);
      if (await this.settings.saveHostPolicy(tx, teamId, policy))
        await this.audit.record(teamId, actor, 'host-policy.updated', teamId, tx);
    });
  }

  async setKey(teamId: string, actor: string, provider: string, value: string): Promise<void> {
    const encrypted = this.requireVault().seal(teamId, provider, value);
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, actor);
      await this.settings.saveKey(tx, teamId, provider, encrypted);
      await this.audit.record(teamId, actor, 'credential.saved', provider, tx);
    });
  }

  async dropKey(teamId: string, actor: string, provider: string): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, actor);
      if (await this.settings.deleteKey(tx, teamId, provider))
        await this.audit.record(teamId, actor, 'credential.removed', provider, tx);
    });
  }

  async rewrap(teamId: string, actor: string): Promise<{ rewrapped: number }> {
    const vault = this.requireVault();
    const rewrapped = await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, actor);
      let changed = 0;
      for (const key of await this.settings.lockKeys(tx, teamId)) {
        const encrypted = this.rewrapKey(vault, teamId, key);
        if (key.encrypted === encrypted) continue;
        await this.settings.saveKey(tx, teamId, key.provider, encrypted);
        changed++;
      }
      for (const rewrap of this.rewraps) changed += await rewrap(tx, teamId, vault);
      if (changed) await this.audit.record(teamId, actor, 'credential.rewrapped', String(changed), tx);
      return changed;
    });
    return { rewrapped };
  }

  async archivesSessions(teamId: string): Promise<boolean> {
    return (await this.settings.archiveSessions(teamId)) ?? false;
  }

  async setArchiveSessions(teamId: string, actor: string, enabled: boolean): Promise<void> {
    await this.database.transaction(async (tx) => {
      await this.access.requireOwner(tx, teamId, actor);
      if (await this.settings.saveArchiveSessions(tx, teamId, enabled))
        await this.audit.record(
          teamId,
          actor,
          enabled ? 'sessions.archive.enabled' : 'sessions.archive.disabled',
          teamId,
          tx,
        );
    });
  }

  private rewrapKey(vault: TeamVault, teamId: string, { provider, encrypted }: SealedKey): string {
    try {
      return vault.rewrap(teamId, provider, encrypted);
    } catch {
      throw CloudProblem.unavailable(
        'team.vault-keys-missing',
        'Retain the previous encryption keys before rotating the team vault.',
      );
    }
  }

  private requireVault(): TeamVault {
    return this.vault.require('team.vault-unconfigured', 'The relay team key vault is not configured.');
  }
}
