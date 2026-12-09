import type { RemoteSkillInstall } from '@pi-kit/remote-protocol';

export type SkillPolicyState = { requiredSkills: string[]; skillInstalls: RemoteSkillInstall[] };
export type SkillPolicyChange = { names: string[] } | { install: RemoteSkillInstall } | { remove: string };
export type SkillPolicyOutcome = (SkillPolicyState & { action: string; target?: string }) | 'limit' | 'unchanged';

export class SkillPolicy {
  static readonly LIMIT = 12;

  static change(saved: SkillPolicyState, change: SkillPolicyChange): SkillPolicyOutcome {
    const installs = new Map(saved.skillInstalls.map((skill) => [skill.name, skill]));
    const names = new Set('names' in change ? change.names : saved.requiredSkills);
    if ('install' in change) installs.set(change.install.name, change.install);
    if ('remove' in change) {
      if (!installs.delete(change.remove)) return 'unchanged';
      names.delete(change.remove);
    }
    for (const name of installs.keys()) names.add(name);
    if (names.size > SkillPolicy.LIMIT) return 'limit';
    const next = { requiredSkills: [...names], skillInstalls: [...installs.values()] };
    if ('install' in change) return { ...next, action: 'skills.installation.saved', target: change.install.name };
    if ('remove' in change) return { ...next, action: 'skills.installation.removed', target: change.remove };
    return { ...next, action: 'skills.updated' };
  }
}
