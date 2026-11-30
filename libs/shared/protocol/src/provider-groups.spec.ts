import { describe, expect, it } from 'vitest';
import { groupProviders, providerConnectionFamily, providerFamily } from './provider-groups';

describe('Qwen provider family', () => {
  it('groups plan and region variants without changing their connection IDs', () => {
    const ids = [
      'qwen-token-plan-individual',
      'qwen-token-plan',
      'qwen-token-plan-individual-cn',
      'qwen-token-plan-cn',
    ];
    const groups = groupProviders(
      ids.map((id) => ({ id, name: id })),
      providerConnectionFamily,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: 'qwen-token-plan', name: 'Qwen' });
    expect(groups[0].connections.map((p) => p.id)).toEqual(ids);
    expect(groupProviders(ids.map((id) => ({ id }))).map((p) => p.id)).toEqual(ids);
  });

  it('does not guess a Qwen connection from arbitrary IDs or names', () => {
    expect(providerFamily({ id: 'custom', name: 'Qwen proxy' }).id).toBe('custom');
    expect(
      groupProviders([{ id: 'qwen' }, { id: 'qwen-token-plan-individual' }], providerConnectionFamily).map((p) => p.id),
    ).toEqual(['qwen', 'qwen-token-plan']);
    expect(providerFamily({ id: 'qwen-token-plan-custom' }).id).toBe('qwen-token-plan-custom');
  });
});
