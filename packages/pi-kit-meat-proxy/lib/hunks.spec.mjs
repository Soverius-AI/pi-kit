import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { excerptOf, splitDiff, weightOf } from './hunks.mjs';

const diff = readFileSync(new URL('./fixtures/outcome.diff', import.meta.url), 'utf8');

describe('splitDiff', () => {
  const hunks = splitDiff(diff);

  it('preserves file order, coordinates and line weights, excluding binary files', () => {
    expect(hunks.map((h) => [h.id, h.added, h.removed, weightOf(h)])).toEqual([
      ['notes/alpha.md@0:1', 3, 0, 3],
      ['notes/beta.md@0:1', 4, 0, 4],
      ['notes/gamma.md@1:1', 2, 1, 3],
      ['notes/gamma.md@20:21', 1, 0, 1],
      ['src/map.ts@1:1', 2, 1, 3],
    ]);
    expect(hunks.some((h) => h.file === 'image.png')).toBe(false);
    expect(hunks[1].lines).toContain('+-- a line that starts with two dashes');
    expect(hunks[2]).toMatchObject({ oldStart: 1, newStart: 1 });
  });

  it('keeps the header as git printed it and the section after it', () => {
    expect(hunks[0].header).toBe('@@ -0,0 +1,3 @@');
    expect(hunks[3].header).toBe('@@ -20,3 +21,4 @@');
    expect(hunks[3].section).toBe('The end.');
  });

  it('reads a path with spaces and a quoted path', () => {
    const spaced = splitDiff(
      'diff --git a/my notes/a b.md b/my notes/a b.md\n--- a/my notes/a b.md\n+++ b/my notes/a b.md\n@@ -1 +1 @@\n-x\n+y\n',
    );
    expect(spaced).toMatchObject([
      { file: 'my notes/a b.md', id: 'my notes/a b.md@1:1', oldLines: 1, newLines: 1, added: 1, removed: 1 },
    ]);
    const quoted = splitDiff(
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"\n--- "a/caf\\303\\251.txt"\n+++ "b/caf\\303\\251.txt"\n@@ -1 +1 @@\n-x\n+y\n',
    );
    expect(quoted[0].file).toBe('café.txt');
  });

  it('survives a diff that was cut in the middle of a hunk, an empty diff and nothing at all', () => {
    const cut = splitDiff('diff --git a/x.txt b/x.txt\n@@ -1,5 +1,5 @@\n-a\n+b\n');
    expect(cut).toHaveLength(1);
    expect(cut[0]).toMatchObject({ added: 1, lines: ['-a', '+b'] });
    expect(splitDiff('')).toEqual([]);
    expect(splitDiff(null)).toEqual([]);
  });

  // These valid POSIX filenames cannot be created on Windows.
  it.skipIf(process.platform === 'win32').each(['true', 'false'])(
    'keeps real Git filenames and hunk ids with core.quotepath=%s',
    (quotePath) => {
      const cwd = mkdtempSync(join(tmpdir(), 'pk-score-paths-'));
      const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
      const names = [
        'bell\x07.txt',
        'back\bspace.txt',
        'form\ffeed.txt',
        'vertical\vtab.txt',
        '😀\t.txt',
        'quote"backslash\\名.txt',
        'line\nbreak.txt',
        'plain b/tricky b/file',
      ];
      try {
        git('init', '-q');
        for (const name of names) {
          mkdirSync(dirname(join(cwd, name)), { recursive: true });
          writeFileSync(join(cwd, name), 'before\n');
        }
        git('add', '.');
        const added = splitDiff(git('-c', `core.quotepath=${quotePath}`, 'diff', '--cached', '--no-renames', '-U0'));
        expect(added.map((hunk) => hunk.file).sort()).toEqual([...names].sort());
        for (const hunk of added) {
          expect(hunk.id).toBe(`${hunk.file}@0:1`);
          expect(hunk.lines).toEqual(['+before']);
        }
        for (const name of names) rmSync(join(cwd, name));
        const deleted = splitDiff(git('-c', `core.quotepath=${quotePath}`, 'diff', '--no-renames', '-U0'));
        expect(deleted.map((hunk) => hunk.file).sort()).toEqual([...names].sort());
        for (const hunk of deleted) {
          expect(hunk.id).toBe(`${hunk.file}@1:0`);
          expect(hunk.lines).toEqual(['-before']);
        }
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );

  it('excerpt: the first changed lines, signs kept and long lines cut', () => {
    expect(excerptOf(hunks[2], 2)).toEqual(['-One old line.', '+One new line.']);
    expect(excerptOf({ lines: [`+${'x'.repeat(300)}`] }, 1, 20)[0]).toHaveLength(20);
  });
});
