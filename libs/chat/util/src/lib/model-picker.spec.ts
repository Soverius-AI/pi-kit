import type { ModelInfo, ModelRef } from '@pi-kit/protocol';
import { describe, expect, it } from 'vitest';
import { FLASK_FILL, flaskStroke, pinPattern, togglePinned } from './model-picker';

const model = (provider: string, id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({
  provider,
  id,
  name: id,
  contextWindow: 200_000,
  reasoning: false,
  levels: ['off'],
  ...extra,
});
const MODELS: ModelInfo[] = [
  model('anthropic', 'claude-sonnet-5-5'),
  model('anthropic', 'claude-opus-5-5'),
  model('anthropic', 'claude-haiku-5-5'),
  model('openrouter', 'gpt-5.2'),
  model('google', 'gemini-3.5-flash'),
  model('llama-swap', 'gemma-4-26b'),
  model('mystery', 'x-1'),
];
const ref = (provider: string, id: string): ModelRef => ({ provider, id });

describe('pinning', () => {
  it('adds a model at the end and removes one that is in', () => {
    const one = togglePinned([], MODELS[0]);
    expect(one).toEqual([ref('anthropic', 'claude-sonnet-5-5')]);
    const two = togglePinned(one, MODELS[4]);
    expect(two.map((r) => r.id)).toEqual(['claude-sonnet-5-5', 'gemini-3.5-flash']);
    expect(togglePinned(two, MODELS[0])).toEqual([ref('google', 'gemini-3.5-flash')]);
  });
  it('writes provider/id, with the thinking level suffix a pin carries', () => {
    expect(pinPattern(ref('anthropic', 'claude-opus-5-5'))).toBe('anthropic/claude-opus-5-5');
    expect(pinPattern({ provider: 'anthropic', id: 'claude-opus-5-5', thinkingLevel: 'high' })).toBe(
      'anthropic/claude-opus-5-5:high',
    );
  });
});

describe('the effort flask', () => {
  it('fills 0 / 30 / 50 / 65 / 80 percent for off / low / medium / high / xhigh', () => {
    expect([FLASK_FILL.off, FLASK_FILL.low, FLASK_FILL.medium, FLASK_FILL.high, FLASK_FILL.xhigh]).toEqual([
      0, 30, 50, 65, 80,
    ]);
    expect(FLASK_FILL.minimal).toBeGreaterThan(0);
    expect(FLASK_FILL.minimal).toBeLessThan(FLASK_FILL.low);
    expect(FLASK_FILL.max).toBe(100);
  });
  it('strokes muted when off, plain for low and medium, primary from high', () => {
    expect(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((l) => flaskStroke(l as never))).toEqual([
      'muted',
      'base',
      'base',
      'base',
      'primary',
      'primary',
      'primary',
    ]);
  });
});
