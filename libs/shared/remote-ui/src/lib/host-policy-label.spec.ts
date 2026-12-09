import { english, german } from '@pi-kit/i18n/testing';
import { HostPolicy } from './host-policy-label';

describe('HostPolicy', () => {
  const state = (value: 'applied' | 'stale' | 'unconfirmed') => ({
    state: value,
    revision: 2,
    appliedRevision: null,
    confirmedAt: null,
  });

  it('names the state of a computer’s team policy, and an unknown one as unconfirmed', () => {
    expect(HostPolicy.label(state('applied'))).toBe('cloud.teams.policy.state.applied');
    expect(HostPolicy.label(state('stale'))).toBe('cloud.teams.policy.state.stale');
    expect(HostPolicy.label(state('unconfirmed'))).toBe('cloud.teams.policy.state.unconfirmed');
    expect(HostPolicy.label(undefined)).toBe('cloud.teams.policy.state.unconfirmed');
  });

  it('has a sentence for every state in both languages', () => {
    for (const value of ['applied', 'stale', 'unconfirmed'] as const) {
      const key = HostPolicy.label(state(value));
      expect(english(key)).not.toBe('');
      expect(german(key)).not.toBe(english(key));
    }
  });
});
