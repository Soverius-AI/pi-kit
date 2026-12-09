import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RemoteRequiredSkills, RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requiredSkillContext, type ChipResources, type ChipSkill } from '../agui/chip-expansion';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { INSTALL_METADATA, installSkill, SkillInstallConflict } from '../skills/skill-installer';

@Injectable()
export class CloudSkills {
  private readonly logger = new Logger(CloudSkills.name);
  private provisioning?: Promise<void>;
  private nextRetry = 0;
  private desiredPolicy = '';

  constructor(@Inject(CONFIG) private readonly config: BackendConfig) {}

  private root(install: RemoteSkillInstall): string {
    const pin = createHash('sha256')
      .update(JSON.stringify([install.name, install.source, install.commit]))
      .digest('hex');
    return join(this.config.dataDir, 'team-skills', pin);
  }

  async installed(install: RemoteSkillInstall): Promise<ChipSkill | undefined> {
    const baseDir = join(this.root(install), 'skills', install.name);
    const filePath = join(baseDir, 'SKILL.md');
    const metadata = join(baseDir, INSTALL_METADATA);
    try {
      if (
        !(await lstat(baseDir)).isDirectory() ||
        !(await lstat(filePath)).isFile() ||
        !(await lstat(metadata)).isFile()
      )
        return undefined;
      const saved = JSON.parse(await readFile(metadata, 'utf8'));
      if (saved.source === install.source && saved.commit === install.commit)
        return { name: install.name, filePath, baseDir };
    } catch {
      return undefined;
    }
    return undefined;
  }

  async ensure(install: RemoteSkillInstall): Promise<boolean> {
    if (await this.installed(install)) return true;
    try {
      await installSkill(
        { ...install, scope: 'user', agentDir: this.root(install), cwd: this.config.defaultCwd },
        this.config.skills,
      );
    } catch (error) {
      if (!(error instanceof SkillInstallConflict)) throw error;
    }
    return !!(await this.installed(install));
  }

  async reconcile(installs: readonly RemoteSkillInstall[], signal: AbortSignal): Promise<boolean> {
    const desired = JSON.stringify(installs);
    if (this.desiredPolicy !== desired) {
      this.desiredPolicy = desired;
      this.nextRetry = 0;
    }
    const installed = await Promise.all(installs.map((install) => this.installed(install)));
    if (installed.every(Boolean)) return true;
    if (!this.provisioning && Date.now() >= this.nextRetry && !signal.aborted) {
      this.nextRetry = Date.now() + 30_000;
      this.provisioning = this.provision(installs, desired, signal).finally(() => {
        this.provisioning = undefined;
      });
    }
    return false;
  }

  private async provision(
    installs: readonly RemoteSkillInstall[],
    desired: string,
    signal: AbortSignal,
  ): Promise<void> {
    for (const install of installs) {
      if (signal.aborted || this.desiredPolicy !== desired) break;
      try {
        if (await this.ensure(install)) continue;
      } catch (error) {
        this.logger.debug(
          `Installing "${install.name}" failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      this.logger.warn(`Could not install required team skill "${install.name}".`);
    }
  }

  async resources(installs: readonly RemoteSkillInstall[], local: ChipResources): Promise<ChipResources> {
    const names = new Set(installs.map(({ name }) => name));
    const pinned = await Promise.all(installs.map((install) => this.installed(install)));
    return {
      ...local,
      skills: [
        ...local.skills.filter(({ name }) => !names.has(name)),
        ...pinned.filter((skill) => skill !== undefined),
      ],
    };
  }

  async context(
    policy: RemoteRequiredSkills,
    loadResources: () => Promise<ChipResources>,
  ): Promise<string | undefined> {
    if (!policy.requiredSkills.length) return undefined;
    const local = await loadResources();
    const resources = policy.skillInstalls?.length ? await this.resources(policy.skillInstalls, local) : local;
    const result = requiredSkillContext(policy.requiredSkills, resources);
    if ('unavailable' in result) throw new Error(`A required team skill is unavailable: ${result.unavailable}.`);
    return result.context;
  }
}
