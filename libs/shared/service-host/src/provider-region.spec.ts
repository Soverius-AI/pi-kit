import { describe, expect, it } from 'vitest';
import { resolveLoginProvider } from './provider-region';

const ids = [
  'qwen-token-plan',
  'qwen-token-plan-cn',
  'qwen-token-plan-individual',
  'qwen-token-plan-individual-cn',
  'minimax',
  'minimax-cn',
  'moonshotai',
  'moonshotai-cn',
  'xiaomi',
  'xiaomi-token-plan-ams',
  'xiaomi-token-plan-cn',
  'xiaomi-token-plan-sgp',
  'zai',
  'zai-coding-cn',
  'openai',
  'custom-cn',
];
const providers = ids.map((id) => ({ id, name: id }));
const resolve = (wanted: string, region?: string) => resolveLoginProvider(providers, wanted, region);

describe('resolveLoginProvider', () => {
  it.each(ids)('preserves the exact installed ID %s without a region', (id) => {
    expect(resolve(id)).toEqual({ id });
  });

  it('defaults qwen to Individual international, never Team', () => {
    expect(resolve('qwen')).toEqual({ id: 'qwen-token-plan-individual' });
    expect(
      resolveLoginProvider(
        providers.filter((p) => p.id !== 'qwen-token-plan-individual'),
        'qwen',
      ),
    ).toEqual({ error: expect.stringContaining('not available') });
  });

  it.each([
    ['qwen', 'china', 'qwen-token-plan-individual-cn'],
    ['qwen', 'cn', 'qwen-token-plan-individual-cn'],
    ['qwen', 'global', 'qwen-token-plan-individual'],
    ['qwen', ' INTERNATIONAL ', 'qwen-token-plan-individual'],
    ['qwen-token-plan', 'china', 'qwen-token-plan-cn'],
    ['qwen-token-plan-individual', 'china', 'qwen-token-plan-individual-cn'],
    ['minimax', 'cn', 'minimax-cn'],
    ['minimax', 'global', 'minimax'],
    ['moonshotai', 'china', 'moonshotai-cn'],
    ['moonshotai', 'international', 'moonshotai'],
    ['zai', 'china', 'zai-coding-cn'],
    ['zai', 'global', 'zai'],
    ['xiaomi-token-plan', 'ap-southeast-1', 'xiaomi-token-plan-sgp'],
    ['xiaomi-token-plan', 'singapore', 'xiaomi-token-plan-sgp'],
    ['xiaomi-token-plan', 'sgp', 'xiaomi-token-plan-sgp'],
    ['xiaomi-token-plan', 'ams', 'xiaomi-token-plan-ams'],
    ['xiaomi-token-plan', 'amsterdam', 'xiaomi-token-plan-ams'],
    ['xiaomi-token-plan', 'cn', 'xiaomi-token-plan-cn'],
    ['xiaomi-token-plan-sgp', 'global', 'xiaomi-token-plan-sgp'],
    ['xiaomi-token-plan-ams', 'international', 'xiaomi-token-plan-ams'],
    ['qwen-token-plan-cn', 'china', 'qwen-token-plan-cn'],
  ])('routes %s --region %s to %s', (wanted, region, id) => {
    expect(resolve(wanted, region)).toEqual({ id });
  });

  it.each(['qwen', 'minimax', 'moonshotai', 'zai'])('does not assume %s international means Singapore', (id) => {
    expect(resolve(id, 'ap-southeast-1')).toEqual({ error: expect.stringContaining('not supported') });
  });

  it.each([
    ['qwen-token-plan-cn', 'global'],
    ['minimax-cn', 'international'],
    ['moonshotai-cn', 'singapore'],
    ['zai-coding-cn', 'global'],
    ['xiaomi-token-plan-ams', 'cn'],
    ['xiaomi-token-plan-sgp', 'ams'],
  ])('rejects contradictory %s --region %s', (id, region) => {
    expect(resolve(id, region)).toEqual({ error: expect.stringContaining('conflicts') });
  });

  it('does not choose between two Xiaomi international endpoints', () => {
    expect(resolve('xiaomi-token-plan', 'global')).toEqual({ error: expect.stringContaining('not supported') });
    expect(resolve('xiaomi-token-plan')).toEqual({ error: expect.stringContaining('requires --region') });
  });

  it.each(['openai', 'custom-cn', 'xiaomi'])(
    'never silently ignores --region for %s or guesses from suffixes',
    (id) => {
      expect(resolve(id, 'china')).toEqual({ error: expect.stringContaining('does not support --region') });
    },
  );

  it.each(['', 'mars', 'us-east-1'])('rejects unsupported region %j', (region) => {
    expect(resolve('qwen', region)).toEqual({ error: expect.stringContaining('Unsupported region') });
  });

  it('keeps an installed provider that shares a family alias instead of rerouting it by region', () => {
    const catalog = [
      { id: 'qwen', name: 'Custom Qwen' },
      { id: 'qwen-token-plan-individual-cn', name: 'Qwen CN' },
    ];
    expect(resolveLoginProvider(catalog, 'qwen')).toEqual({ id: 'qwen' });
    expect(resolveLoginProvider(catalog, 'qwen', 'cn')).toEqual({
      error: expect.stringContaining('does not support --region'),
    });
  });

  it('rejects unknown IDs and names instead of fuzzy matching', () => {
    expect(resolve('missing')).toEqual({ error: expect.stringContaining('Unknown or unavailable') });
    expect(resolveLoginProvider([{ id: 'other', name: 'qwen' }], 'qwen')).toEqual({
      error: expect.stringContaining('not available'),
    });
    expect(resolve('qwen-made-up', 'cn')).toEqual({ error: expect.stringContaining('Unknown or unavailable') });
  });

  it('requires both an explicit source ID and the regional target to be installed', () => {
    expect(resolveLoginProvider([{ id: 'minimax', name: 'MiniMax' }], 'minimax', 'cn')).toEqual({
      error: expect.stringContaining('minimax-cn'),
    });
    expect(resolveLoginProvider([{ id: 'minimax-cn', name: 'MiniMax CN' }], 'minimax', 'cn')).toEqual({
      error: expect.stringContaining('"minimax" is not available'),
    });
    expect(resolveLoginProvider([], 'qwen', 'cn')).toEqual({ error: expect.stringContaining('not available') });
  });

  it('does not mutate the supplied catalog', () => {
    const catalog = Object.freeze([Object.freeze({ id: 'minimax', name: 'MiniMax' })]);
    expect(resolveLoginProvider(catalog, 'minimax')).toEqual({ id: 'minimax' });
  });
});
