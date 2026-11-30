import { describe, expect, it } from 'vitest';
import { groupProviders, providerFamily } from './provider-groups';

describe('Qwen provider family', () => {
  it('groups plan and region variants without changing their connection IDs', () => {
    const ids = [
      'qwen-token-plan-individual',
      'qwen-token-plan',
      'qwen-token-plan-individual-cn',
      'qwen-token-plan-cn',
    ];
    const groups = groupProviders(ids.map((id) => ({ id, name: id })));
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: 'qwen', name: 'Qwen' });
    expect(groups[0].connections.map((p) => p.id)).toEqual(ids);
  });

  it('does not guess a Qwen connection from arbitrary IDs or names', () => {
    expect(providerFamily({ id: 'custom', name: 'Qwen proxy' }).id).toBe('custom');
    expect(providerFamily({ id: 'qwen-token-plan-custom' }).id).toBe('qwen-token-plan-custom');
  });
});
