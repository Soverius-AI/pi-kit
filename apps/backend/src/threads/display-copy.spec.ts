import type { Message } from '@ag-ui/core';
import type { PiSessionEntry } from '@pi-kit/pi-adapter';
import { describe, expect, it } from 'vitest';
import { copiedDisplay } from './display-copy';

const entry = (id: string, parentId: string | null, role: string, text: string, at = 1): PiSessionEntry => ({
  type: 'message',
  id,
  parentId,
  timestamp: `2026-12-01T10:00:0${at}.000Z`,
  message: { role, content: [{ type: 'text', text }] },
});
const card = (id: string): Message[] => [
  {
    id: `${id}-call`,
    role: 'assistant',
    content: '',
    toolCalls: [{ id, type: 'function', function: { name: 'bash', arguments: '{}' } }],
  },
  { id: `${id}-result`, role: 'tool', toolCallId: id, content: 'done' },
];

const source = [
  entry('q', null, 'user', 'Run the tests', 1),
  entry('a', 'q', 'assistant', 'All tests pass.', 2),
  entry('b', 'q', 'assistant', 'Trying another way.', 3),
];
const display = new Map([
  ['a', card('a')],
  ['b', card('b')],
  ['gone', card('gone')],
]);

describe('copiedDisplay', () => {
  it('keeps the IDs pi kept, and drops cards of entries the copy does not hold', () => {
    const clone = [source[0], { ...source[1], parentId: 'q' }];
    expect(copiedDisplay(display, source, clone)).toEqual(new Map([['a', card('a')]]));
  });

  it('follows an entry whose ID the copy changed, by its content', () => {
    const copy = [
      { ...source[0], id: 'q2' },
      { ...source[1], id: 'a2', parentId: 'q2' },
      { ...source[2], id: 'b2', parentId: 'q2' },
    ];
    expect(copiedDisplay(display, source, copy)).toEqual(
      new Map([
        ['a2', card('a')],
        ['b2', card('b')],
      ]),
    );
  });

  it('does not attach a card to an entry that only shares the ID, or to one of two entries that read the same', () => {
    const reused = [{ ...entry('a', 'q', 'assistant', 'Something else.', 4) }];
    expect(copiedDisplay(display, source, reused).size).toBe(0);
    const twins = [
      { ...source[1], id: 'x1' },
      { ...source[1], id: 'x2' },
    ];
    expect(copiedDisplay(display, source, twins).size).toBe(0);
  });
});
