import type { RemoteSkillInstall, RunnerJobInput } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { RunnerJobRules } from './runner-job-rules';

const spec = (change: Partial<RunnerJobInput> = {}) =>
  ({ repository: 'https://github.com/acme/app.git', labels: [], ...change }) as RunnerJobInput;
const machines = { mode: 'machine' as const, repositories: ['https://github.com/acme/app.git'] };

describe('RunnerJobRules.admission', () => {
  it('accepts a job for a repository of its group and refuses any other', () => {
    expect(RunnerJobRules.admission(machines, spec())).toBe('accepted');
    expect(RunnerJobRules.admission(machines, spec({ repository: 'https://github.com/acme/other.git' }))).toBe(
      'outside-group',
    );
  });

  it('lets labels select a machine but not a Kubernetes pool', () => {
    expect(RunnerJobRules.admission(machines, spec({ labels: ['gpu'] }))).toBe('accepted');
    expect(RunnerJobRules.admission({ ...machines, mode: 'kubernetes' }, spec({ labels: ['gpu'] }))).toBe(
      'labels-unsupported',
    );
    expect(RunnerJobRules.admission({ ...machines, mode: 'kubernetes' }, spec())).toBe('accepted');
  });
});

describe('RunnerJobRules.publication', () => {
  it('returns the pull request that already exists before anything else', () => {
    expect(RunnerJobRules.publication({ state: 'failed', pullRequest: 'https://pr', diff: undefined })).toEqual({
      existing: 'https://pr',
    });
  });

  it('publishes only a succeeded job that produced a diff', () => {
    expect(RunnerJobRules.publication({ state: 'succeeded', pullRequest: null, diff: 'diff' })).toEqual({
      diff: 'diff',
    });
    expect(RunnerJobRules.publication({ state: 'succeeded', pullRequest: null, diff: '' })).toBe('not-publishable');
    expect(RunnerJobRules.publication({ state: 'failed', pullRequest: null, diff: 'diff' })).toBe('not-publishable');
  });
});

describe('RunnerJobRules.workPolicy', () => {
  const install = { name: 'lint', source: 'soverius/lint' } as RemoteSkillInstall;
  const policy = { requiredSkills: ['lint'], keys: { openai: 'key-o', anthropic: 'key-a' } };

  it('hands a runner exactly the provider key it asked for', () => {
    expect(RunnerJobRules.workPolicy(policy, { skillInstalls: false, provider: 'anthropic' })).toEqual({
      requiredSkills: ['lint'],
      keys: { anthropic: 'key-a' },
    });
  });

  it('picks the only approved provider and refuses to guess between several', () => {
    const single = { requiredSkills: [], keys: { openai: 'key-o' } };
    expect(RunnerJobRules.workPolicy(single, { skillInstalls: false })).toEqual({
      requiredSkills: [],
      keys: { openai: 'key-o' },
    });
    expect(RunnerJobRules.workPolicy(policy, { skillInstalls: false })).toBe('provider-not-approved');
    expect(RunnerJobRules.workPolicy(policy, { skillInstalls: false, provider: 'mistral' })).toBe(
      'provider-not-approved',
    );
  });

  it('gives no key when the team approved no provider', () => {
    expect(
      RunnerJobRules.workPolicy({ requiredSkills: [], keys: {} }, { skillInstalls: false, provider: 'x' }),
    ).toEqual({
      requiredSkills: [],
      keys: {},
    });
  });

  it('requires a runner that can install team skills when the team has installations', () => {
    const installing = { ...policy, skillInstalls: [install], keys: {} };
    expect(RunnerJobRules.workPolicy(installing, { skillInstalls: false })).toBe('skills-unsupported');
    expect(RunnerJobRules.workPolicy(installing, { skillInstalls: true })).toEqual({
      requiredSkills: ['lint'],
      skillInstalls: [install],
      keys: {},
    });
  });
});

describe('RunnerJobRules.runnerLabels', () => {
  it('adds the platform and architecture once', () => {
    expect(RunnerJobRules.runnerLabels(['gpu', 'linux'], 'linux', 'arm64')).toEqual(['gpu', 'linux', 'arm64']);
  });
});

describe('RunnerJobRules.afterRelease', () => {
  it('keeps a released job queued while another runner could still read it', () => {
    expect(RunnerJobRules.afterRelease({ released: 1, readers: 1 })).toBe('queued');
    expect(RunnerJobRules.afterRelease({ released: 2, readers: 5 })).toBe('queued');
  });

  it('gives a job up once three runners released it or none is left to read it', () => {
    expect(RunnerJobRules.afterRelease({ released: 3, readers: 5 })).toBe('unreadable');
    expect(RunnerJobRules.afterRelease({ released: 1, readers: 0 })).toBe('unreadable');
  });
});
