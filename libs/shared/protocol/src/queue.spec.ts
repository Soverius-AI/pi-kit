import { describe, expect, it } from 'vitest';
import { mergeQueue } from './queue';

describe('mergeQueue', () => {
  it('joins messages in delivery order and steers only when steering is present', () => {
    expect(mergeQueue({ steering: [], followUp: ['b', 'c'] })).toEqual({ kind: 'followUp', text: 'b\n\nc' });
    expect(mergeQueue({ steering: ['a', 'b'], followUp: ['c'] })).toEqual({ kind: 'steer', text: 'a\n\nb\n\nc' });
  });
  it('has nothing to merge in an empty queue', () => {
    expect(mergeQueue({ steering: [], followUp: [] })).toBeUndefined();
  });
});
