import type { RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { SkillPolicy } from './skill-policy';

const install = (name: string) => ({ name, source: `soverius/${name}` }) as RemoteSkillInstall;
const empty = { requiredSkills: [], skillInstalls: [] };

describe('SkillPolicy.change', () => {
  it('replaces the required names and keeps every installed skill required', () => {
    const saved = { requiredSkills: ['lint', 'review'], skillInstalls: [install('lint')] };
    expect(SkillPolicy.change(saved, { names: ['deploy'] })).toEqual({
      requiredSkills: ['deploy', 'lint'],
      skillInstalls: [install('lint')],
      action: 'skills.updated',
    });
  });

  it('adds an installation and requires its skill', () => {
    expect(SkillPolicy.change({ ...empty, requiredSkills: ['review'] }, { install: install('lint') })).toEqual({
      requiredSkills: ['review', 'lint'],
      skillInstalls: [install('lint')],
      action: 'skills.installation.saved',
      target: 'lint',
    });
  });

  it('removes an installation together with its required name and ignores an unknown one', () => {
    const saved = { requiredSkills: ['review', 'lint'], skillInstalls: [install('lint')] };
    expect(SkillPolicy.change(saved, { remove: 'lint' })).toEqual({
      requiredSkills: ['review'],
      skillInstalls: [],
      action: 'skills.installation.removed',
      target: 'lint',
    });
    expect(SkillPolicy.change(saved, { remove: 'unknown' })).toBe('unchanged');
  });

  it('allows twelve required skills and refuses a thirteenth', () => {
    const names = Array.from({ length: SkillPolicy.LIMIT }, (_, index) => `skill-${index}`);
    expect(SkillPolicy.change(empty, { names })).toMatchObject({ requiredSkills: names });
    expect(SkillPolicy.change({ ...empty, requiredSkills: names }, { install: install('extra') })).toBe('limit');
    expect(SkillPolicy.change(empty, { names: [...names, 'extra'] })).toBe('limit');
  });
});
