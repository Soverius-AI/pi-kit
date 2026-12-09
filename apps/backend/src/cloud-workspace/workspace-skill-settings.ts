import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { DEFAULT_SKILLS_CONFIG, type BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { CloudLink } from '../cloud-host/cloud-link';
import { PiSessionService } from '../pi/pi-session.service';
import { installSkill, previewSkill } from '../skills/skill-installer';
import { SkillCatalog } from '../skills/skills-search';

type SkillInput = Extract<
  WorkspaceSettingsInput,
  { action: 'skillSearch' | 'skillPreview' | 'skillInstall' | 'skillProgress' }
>;
type SkillJob = { scope: string; result: WorkspaceSettingsResult };

@Injectable()
export class WorkspaceSkillSettings {
  private readonly jobs = new Map<string, SkillJob>();

  constructor(
    @Inject(CONFIG) private readonly config: Pick<BackendConfig, 'defaultCwd' | 'skills'>,
    private readonly sessions: PiSessionService,
    private readonly catalog: SkillCatalog,
    link: CloudLink,
  ) {
    link.onChange((next) => {
      if (!next.host) this.jobs.clear();
    });
  }

  async execute(scope: string, input: SkillInput): Promise<WorkspaceSettingsResult> {
    switch (input.action) {
      case 'skillSearch': {
        const response = await this.catalog.search(input.query.q);
        return { kind: 'skillSearch', results: response.results.slice(0, 25), problem: response.error };
      }
      case 'skillPreview':
        return this.start(scope, async () => {
          const { name, source, commit, content, warnings } = await previewSkill(input.skill, this.config.skills);
          return {
            kind: 'skillPreview',
            detail: {
              name,
              source,
              commit,
              content: content.slice(0, 40_000),
              warnings:
                content.length > 40_000
                  ? ['Preview shortened to the first 40,000 characters.', ...warnings.slice(0, 39)]
                  : warnings.slice(0, 40),
            },
          };
        });
      case 'skillInstall':
        return this.start(scope, async () => {
          await installSkill(
            {
              ...input.skill,
              scope: 'user',
              agentDir: await this.sessions.agentDir(),
              cwd: this.config.defaultCwd,
            },
            this.config.skills,
          );
          await this.sessions.reloadIdleSessions();
          return { kind: 'skillInstalled', name: input.skill.name };
        });
      case 'skillProgress': {
        const job = this.jobs.get(input.id);
        if (job?.scope !== scope) throw new NotFoundException('The skill operation expired.');
        return job.result;
      }
    }
  }

  private start(scope: string, run: () => Promise<WorkspaceSettingsResult>): WorkspaceSettingsResult {
    if (this.config.skills?.offline ?? DEFAULT_SKILLS_CONFIG.offline)
      throw new ConflictException('Skill checkout is unavailable while this workspace is offline.');
    if (
      this.jobs.size >= 40 ||
      [...this.jobs.values()].filter(({ result }) => result.kind === 'skillPending').length >= 2
    )
      throw new ConflictException('Wait for a skill operation to finish and try again.');
    const id = randomUUID();
    const job: SkillJob = { scope, result: { kind: 'skillPending', id } };
    this.jobs.set(id, job);
    void run()
      .then(
        (result) => {
          job.result = result;
        },
        (error: unknown) => {
          job.result = {
            kind: 'failure',
            message: error instanceof Error ? error.message.slice(0, 300) : 'The skill operation failed.',
          };
        },
      )
      .finally(() => {
        setTimeout(() => this.jobs.delete(id), 5 * 60_000).unref();
      });
    return job.result;
  }
}
