import type { ReviewComment } from '@pi-kit/protocol';
import { describe, expect, it } from 'vitest';
import { buildReviewMessage, commentRef, orderComments } from '../index';

const note: ReviewComment = {
  id: 'a',
  file: 'a.ts',
  line: 7,
  side: 'new',
  snippet: 'a\nb\n',
  text: 'First line.\n\nSecond paragraph.',
};
const removed: ReviewComment = { ...note, id: 'b', side: 'old', snippet: '  ', text: 'Why remove this?' };

describe('review messages', () => {
  it('orders by file, line and side without mutating the input', () => {
    const comments = [{ ...note, id: 'c', file: 'b.ts' }, { ...note, id: 'd', line: 40 }, note, removed];
    expect(orderComments(comments).map((x) => x.id)).toEqual(['b', 'a', 'd', 'c']);
    expect(comments.map((x) => x.id)).toEqual(['c', 'd', 'a', 'b']);
  });

  it('identifies ranges and distinguishes removed lines', () => {
    expect(commentRef({ ...note, endLine: 7 })).toBe('a.ts:7');
    expect(commentRef({ ...note, endLine: 9 })).toBe('a.ts:7-9');
    expect(commentRef({ ...removed, endLine: 9 })).toContain('a.ts:7-9 (removed lines');
  });

  it('quotes multiline snippets, preserves comments and skips blank snippets', () => {
    const single = buildReviewMessage([note]);
    expect(single).toContain('1 comment on 1 file');
    expect(single).toContain('a.ts:7\n> a\n> b\n' + note.text);
    const message = buildReviewMessage([{ ...removed, file: 'b.ts' }, note]);
    expect(message).toContain('2 comments on 2 files');
    expect(message).toContain(note.text + '\n\nb.ts:7 (removed line, as it was before the change)\n' + removed.text);
  });
});
