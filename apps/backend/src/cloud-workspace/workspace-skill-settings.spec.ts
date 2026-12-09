import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CloudLink } from '../cloud-host/cloud-link';
import { DesktopBridge } from '../desktop/desktop-bridge';
import type { PiSessionService } from '../pi/pi-session.service';
import type { SkillCatalog } from '../skills/skills-search';
import { WorkspaceSkillSettings } from './workspace-skill-settings';

vi.mock('../skills/skill-installer', () => ({
  previewSkill: () => new Promise(() => undefined),
  installSkill: () => new Promise(() => undefined),
}));

class Skills {
  static readonly scope = 'a'.repeat(64);
  static readonly skill = { name: 'review', source: 'soverius/review' };

  readonly link = new CloudLink(
    {
      managedHost: {
        origin: 'https://cloud.example.test',
        id: '5987f389-cc70-4bbd-95b3-d7a7798fb180',
        key: 'k'.repeat(43),
      },
    },
    new DesktopBridge(),
  );
  readonly settings = new WorkspaceSkillSettings(
    { defaultCwd: '/unused', skills: { offline: false } },
    {} as PiSessionService,
    {} as SkillCatalog,
    this.link,
  );

  async preview(): Promise<string> {
    const started = await this.settings.execute(Skills.scope, { action: 'skillPreview', skill: Skills.skill });
    if (started.kind !== 'skillPending') throw new Error('The preview did not start.');
    return started.id;
  }

  progress(id: string) {
    return this.settings.execute(Skills.scope, { action: 'skillProgress', id });
  }
}

describe('WorkspaceSkillSettings', () => {
  it('keeps a skill job for the member that started it while the computer stays linked', async () => {
    const skills = new Skills();
    const id = await skills.preview();
    await expect(skills.progress(id)).resolves.toEqual({ kind: 'skillPending', id });
    await expect(skills.settings.execute('b'.repeat(64), { action: 'skillProgress', id })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('cancels the pending skill jobs when the computer is unlinked from Cloud', async () => {
    const skills = new Skills();
    const first = await skills.preview();
    const second = await skills.preview();
    await expect(skills.preview()).rejects.toThrow('Wait for a skill operation to finish and try again.');
    skills.link.replace({});
    await expect(skills.progress(first)).rejects.toThrow('The skill operation expired.');
    await expect(skills.progress(second)).rejects.toThrow('The skill operation expired.');
    await expect(skills.preview()).resolves.toEqual(expect.any(String));
  });
});
