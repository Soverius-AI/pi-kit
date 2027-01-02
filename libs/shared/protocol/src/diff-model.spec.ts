import { describe, expect, it } from 'vitest';
import {
  approvedReview,
  buildRows,
  countByFile,
  defaultAnchor,
  diffTextParts,
  findInDiff,
  hunksToModel,
  modelFromActivity,
  nextPatch,
  reviewBatchOf,
  snippetOf,
  type ReviewComment,
} from './index';

const hunk = (oldStart: number, newStart: number, lines: string[]) => ({
  oldStart,
  oldLines: lines.filter((l) => !l.startsWith('+')).length,
  newStart,
  newLines: lines.filter((l) => !l.startsWith('-')).length,
  lines,
});

const diff = modelFromActivity({
  path: 'a.ts',
  hunks: [hunk(40, 40, [' keep', '-old line', '+new line', '+extra', ' tail'])],
});
const added = (text: string) => modelFromActivity({ path: 'b.ts', written: true, hunks: [hunk(0, 1, ['+' + text])] });
const old: ReviewComment = { id: 'a', file: diff.path, side: 'old', line: 41, snippet: 'old line', text: 'why' };
const range: ReviewComment = { ...old, id: 'b', side: 'new', line: 40, endLine: 41, snippet: 'keep\nnew line' };

describe('review rows', () => {
  it('numbers and anchors each side independently across an insertion', () => {
    const [model] = diff.hunks;
    expect(diff).toMatchObject({ status: 'M', added: 2, removed: 1 });
    expect(model.lines.map((l) => [l.oldNo, l.newNo])).toEqual([
      [40, 40],
      [41, null],
      [null, 41],
      [null, 42],
      [42, 43],
    ]);
    expect(defaultAnchor(model.lines[1])).toMatchObject({ side: 'old', line: 41 });
    expect(defaultAnchor(model.lines[2])).toMatchObject({ side: 'new', line: 41 });
    expect(added('a')).toMatchObject({
      status: 'A',
      added: 1,
      removed: 0,
      hunks: [{ lines: [{ oldNo: null, newNo: 1 }] }],
    });
  });

  it('pairs replacement runs without joining an addition to a subsequent removal', () => {
    const [model] = hunksToModel([hunk(1, 1, [' a', '-x', '-y', '+X', ' z', '+A', '-b'])]);
    expect(model.split.map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      ['a', 'a'],
      ['x', 'X'],
      ['y', null],
      ['z', 'z'],
      [null, 'A'],
      ['b', null],
    ]);
  });

  it('places comments under their last line and marks only their own side', () => {
    const rows = buildRows(diff, 'unified', [old, range], null);
    expect(rows[0]).toMatchObject({ header: '@@ -40,3 +40,4 @@', id: 'a.ts@40:40' });
    const unified = rows.filter((r) => r.kind === 'unified');
    expect(unified.map((r) => r.comments)).toEqual([[], [old], [range], [], []]);
    const split = buildRows(diff, 'split', [old, range], null).filter((r) => r.kind === 'split');
    expect(split[1].comments).toEqual([old, range]);
    expect(split[2]).toMatchObject({ left: null, right: { row: { text: 'extra' } } });
    expect(countByFile([old, range, { ...old, file: 'b.ts' }])).toEqual(
      new Map([
        ['a.ts', 2],
        ['b.ts', 1],
      ]),
    );
  });

  it('replaces an edited range with one draft and skips removed lines', () => {
    const unified = buildRows(diff, 'unified', [range], range).filter((r) => r.kind === 'unified');
    expect(unified.map((r) => r.marked)).toEqual([true, false, true, false, false]);
    expect(unified.flatMap((r) => r.comments)).toEqual([]);
    expect(unified.map((r) => r.draft?.id)).toEqual([undefined, undefined, 'b', undefined, undefined]);
    const split = buildRows(diff, 'split', [range], null).filter((r) => r.kind === 'split');
    expect(split.map((r) => [r.markedOld, r.markedNew])).toEqual([
      [false, true],
      [false, true],
      [false, false],
      [false, false],
    ]);
    expect(snippetOf(diff, 'new', 40, 41, true)).toBe(range.snippet);
    expect(snippetOf(diff, 'old', 40, 41, true)).toBe('keep\nold line');
    expect(() => snippetOf(diff, 'new', 39, 41, true)).toThrow('continuous range');
  });
});

describe('find in diff', () => {
  it('indexes visible occurrences in display order for each layout', () => {
    const model = modelFromActivity({
      path: 'x',
      hunks: [hunk(1, 1, [' Needle', '-old needle', '+new needle needle'])],
    });
    const rows = buildRows(model, 'unified', [], null);
    expect(findInDiff(rows, 'needle').matches.map((m) => m.row)).toEqual([1, 2, 3, 3]);
    expect(findInDiff(rows, 'needle', true).matches).toHaveLength(3);
    const split = findInDiff(buildRows(model, 'split', [], null), 'needle');
    expect(split.matches.map((m) => m.side)).toEqual(['old', 'new', 'old', 'new', 'new']);
    expect(split.byCell.get('2:new')).toHaveLength(2);
  });

  it('highlights literal text without shifting Unicode offsets', () => {
    const text = 'İ İ <b>[.*]</b> [.*]';
    const rows = buildRows(added(text), 'unified', [], null);
    const index = findInDiff(rows, '[.*]');
    expect(index.matches[0]).toMatchObject({ start: 7, end: 11 });
    const parts = diffTextParts(text, index.byCell.get('1:unified'));
    expect(parts.map((p) => p.text).join('')).toBe(text);
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(['[.*]', '[.*]']);
  });

  it('bounds highlighting on huge lines while retaining the active match', () => {
    const text = 'x'.repeat(100_000);
    const rows = buildRows(added(text), 'unified', [], null);
    expect(findInDiff(rows, '').matches).toEqual([]);
    const { matches } = findInDiff(rows, 'x');
    expect(matches).toHaveLength(text.length);
    const current = matches.at(-1);
    const parts = diffTextParts(text, matches, current);
    expect(parts.filter((p) => p.match)).toHaveLength(200);
    expect(parts.some((p) => p.match === current)).toBe(true);
    expect(parts.map((p) => p.text).join('')).toBe(text);
  });
});

it('forwards only valid nonempty review batches', () => {
  expect(reviewBatchOf({ review: { comments: [old] } })?.comments).toEqual([old]);
  for (const comments of [[], [{ ...old, line: 'three' }]])
    expect(reviewBatchOf({ review: { comments } })).toBeUndefined();
  expect(reviewBatchOf(undefined)).toBeUndefined();
});

it('scans patches lazily in both directions and stops on cancellation', async () => {
  const paths = ['a', 'b', 'c', 'd', 'e'];
  const calls: string[] = [];
  const load = async (path: string) => {
    calls.push(path);
    return { ...diff, path };
  };
  expect((await nextPatch(paths, 'd', 1, load, (m) => m.path === 'b'))?.path).toBe('b');
  expect(calls).toEqual(['e', 'a', 'b']);
  expect((await nextPatch(paths, 'a', -1, load, () => true))?.path).toBe('e');
  const cancel = new AbortController();
  await expect(
    nextPatch(
      paths,
      'b',
      1,
      async (p) => {
        cancel.abort();
        return load(p);
      },
      () => true,
      cancel.signal,
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
it('approves only a detached copy of the exact review the user saw', () => {
  const a = { ...old, text: 'old' };
  const b = { ...a, id: 'b' };
  for (const latest of [[a], [a, b, { ...b, id: 'c' }], [a, { ...b, snippet: 'changed' }], [a, { ...b, text: 'new' }]])
    expect(approvedReview([a, b], latest)).toBeUndefined();
  const frozen = approvedReview([a, b], [b, a]);
  a.text = 'new';
  expect(frozen?.[0].text).toBe('old');
});
