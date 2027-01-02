import { z } from 'zod';
import type { ReviewComment } from './review';
import { hunkId } from './score';
import type { PiActivityContent, PiDiffHunk } from './activities';

/**
 * The diff model: what `GET /api/threads/:id/changes/:file` returns and what the diff viewer
 * (`libs/shared/ui`) draws. The backend computes it (so the renderer never parses a patch); `hunksToModel` is the one
 * place that turns unified-diff hunks into rows, and the renderer reuses it for the `pi.diff` activity of an
 * `edit` / `write` call in the transcript.
 */

export const DiffRowSchema = z.object({
  kind: z.enum(['ctx', 'add', 'del']),
  /** Line number in the old file; `null` for an added line. */
  oldNo: z.number().int().nullable(),
  /** Line number in the new file; `null` for a removed line. */
  newNo: z.number().int().nullable(),
  /** The line without its leading ` `, `+` or `-`. */
  text: z.string(),
});
export type DiffRow = z.infer<typeof DiffRowSchema>;

/** One row of the split view: a removed line beside the line that replaced it, or a context line on both sides. */
export const SplitRowSchema = z.object({ left: DiffRowSchema.nullable(), right: DiffRowSchema.nullable() });
export type SplitRow = z.infer<typeof SplitRowSchema>;

export const DiffHunkModelSchema = z.object({
  header: z.string(),
  oldStart: z.number().int(),
  oldLines: z.number().int(),
  newStart: z.number().int(),
  newLines: z.number().int(),
  lines: z.array(DiffRowSchema),
  split: z.array(SplitRowSchema),
});
export type DiffHunkModel = z.infer<typeof DiffHunkModelSchema>;

export const FileStatusSchema = z.enum(['M', 'A', 'D']);
export type FileStatus = z.infer<typeof FileStatusSchema>;

export const DiffModelSchema = z
  .object({
    reviewKey: z.string().optional(),
    reviewed: z.boolean().optional(),
    path: z.string(),
    status: FileStatusSchema,
    added: z.number().int(),
    removed: z.number().int(),
    binary: z.boolean(),
    /** The file is too big to diff here; `hunks` is empty. */
    tooLarge: z.boolean(),
    hunks: z.array(DiffHunkModelSchema),
    /** Said to the user above the diff (a fallback, a binary file, a file that is gone). */
    note: z.string().optional(),
  })
  .meta({ id: 'DiffModel' });
export type DiffModel = z.infer<typeof DiffModelSchema>;

/** Rows for one hunk: numbers the lines from the hunk header and pairs removed lines with the added ones for the split view. */
function hunkRows(hunk: PiDiffHunk): { lines: DiffRow[]; split: SplitRow[] } {
  const lines: DiffRow[] = [];
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  for (const raw of hunk.lines) {
    const sign = raw[0];
    const text = raw.slice(1);
    if (sign === '+') lines.push({ kind: 'add', oldNo: null, newNo: newNo++, text });
    else if (sign === '-') lines.push({ kind: 'del', oldNo: oldNo++, newNo: null, text });
    else lines.push({ kind: 'ctx', oldNo: oldNo++, newNo: newNo++, text });
  }
  return { lines, split: splitRows(lines) };
}

/** A run of removed lines followed by a run of added ones becomes side-by-side pairs; the longer run overhangs. */
export function splitRows(lines: readonly DiffRow[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let removed: DiffRow[] = [];
  let added: DiffRow[] = [];
  const flush = (): void => {
    const count = Math.max(removed.length, added.length);
    for (let i = 0; i < count; i++) rows.push({ left: removed[i] ?? null, right: added[i] ?? null });
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === 'del') {
      // A removal after additions starts a new pair block.
      if (added.length > 0) flush();
      removed.push(line);
    } else if (line.kind === 'add') {
      added.push(line);
    } else {
      flush();
      rows.push({ left: line, right: line });
    }
  }
  flush();
  return rows;
}

export function hunksToModel(hunks: readonly PiDiffHunk[]): DiffHunkModel[] {
  return hunks.map((hunk) => ({
    header: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    ...hunkRows(hunk),
  }));
}

export function countChanges(hunks: readonly DiffHunkModel[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'add') added += 1;
      else if (line.kind === 'del') removed += 1;
    }
  }
  return { added, removed };
}

/**
 * Pure part of the diff viewer: turns a `DiffModel` plus the comments and the open editor into the flat
 * list of rows the viewer draws, in unified or split layout. No Angular, no state.
 */

export type DiffMode = 'unified' | 'split';

/** A place a comment can be attached to: a line of the old or of the new file, or a range of lines on one side. */
export interface Anchor {
  side: 'old' | 'new';
  line: number;
  /** The last line of a range (inclusive); absent for one line. */
  endLine?: number;
  /** The line's text (the lines' texts, joined with newlines, for a range), kept with the comment. */
  snippet: string;
}

/** The last line a comment or editor covers: where its card sits. */
export const lastLine = (a: Pick<Anchor, 'line' | 'endLine'>): number => a.endLine ?? a.line;

/** Is `line` on `side` inside the anchor's range? */
export const covers = (a: Pick<Anchor, 'side' | 'line' | 'endLine'>, side: 'old' | 'new', line: number): boolean =>
  a.side === side && line >= a.line && line <= lastLine(a);

/** The text of lines `from` to `to` (inclusive) on one side of the model, joined with newlines, for a range's snippet. */
export function snippetOf(model: DiffModel, side: 'old' | 'new', from: number, to: number, continuous = false): string {
  const lines: string[] = [];
  for (const hunk of model.hunks) {
    for (const row of hunk.lines) {
      const no = side === 'old' ? row.oldNo : row.newNo;
      if (no !== undefined && no !== null && no >= from && no <= to) lines.push(row.text);
    }
  }
  if (continuous && (!lines.length || lines.length !== to - from + 1))
    throw new Error('Select a continuous range within the displayed diff.');
  return lines.join('\n');
}

/** Anchor the same inclusive selection in both renderers. */
export function spanAnchor(model: DiffModel, a: Anchor, b: Anchor, continuous = false): Anchor {
  if (a.side !== b.side) return a;
  const line = Math.min(a.line, b.line),
    endLine = Math.max(a.line, b.line);
  return {
    side: a.side,
    line,
    ...(endLine > line ? { endLine } : {}),
    snippet: line === endLine ? b.snippet : snippetOf(model, a.side, line, endLine, continuous),
  };
}

/** The editor that is open: a new comment on `anchor`, or an existing comment (`id`) being changed. */
export interface Draft extends Anchor {
  id?: string;
  text?: string;
}

export interface HunkRow {
  kind: 'hunk';
  key: string;
  header: string;
  /** `path@oldStart:newStart`, the id a hunk label is stored under. */
  id: string;
}

export interface UnifiedRow {
  kind: 'unified';
  key: string;
  row: DiffRow;
  /** The anchor a click on `+` uses: the new side of a context or added line, the old side of a removed one. */
  anchor: Anchor;
  /** Inside the range of a comment or of the open editor (the card itself sits under the range's last line). */
  marked: boolean;
  comments: ReviewComment[];
  draft?: Draft;
}

/** One half of a split row. */
export interface Cell {
  row: DiffRow;
  anchor: Anchor;
}

export interface SplitViewRow {
  kind: 'split';
  key: string;
  left: Cell | null;
  right: Cell | null;
  /** Each half inside the range of a comment or of the open editor. */
  markedOld: boolean;
  markedNew: boolean;
  comments: ReviewComment[];
  draft?: Draft;
}

export type ViewRow = HunkRow | UnifiedRow | SplitViewRow;

export const sameAnchor = (a: Pick<Anchor, 'side' | 'line'>, b: Pick<Anchor, 'side' | 'line'>): boolean =>
  a.side === b.side && a.line === b.line;
/** A comment or editor is hosted by the row of its last line. */
const hostedBy = (host: Pick<Anchor, 'side' | 'line'>, a: Pick<Anchor, 'side' | 'line' | 'endLine'>): boolean =>
  host.side === a.side && host.line === lastLine(a);

const oldAnchor = (row: DiffRow): Anchor => ({ side: 'old', line: row.oldNo ?? 0, snippet: row.text });
const newAnchor = (row: DiffRow): Anchor => ({ side: 'new', line: row.newNo ?? 0, snippet: row.text });
const cell = (row: DiffRow | null, side: 'old' | 'new'): Cell | null =>
  row ? { row, anchor: side === 'old' ? oldAnchor(row) : newAnchor(row) } : null;

/** A removed line is commented on its old number; every other line on its new one. */
export function defaultAnchor(row: DiffRow): Anchor {
  return row.kind === 'del' ? oldAnchor(row) : newAnchor(row);
}

export function buildRows(
  model: DiffModel,
  mode: DiffMode,
  comments: readonly ReviewComment[],
  draft: Draft | null,
): ViewRow[] {
  const out: ViewRow[] = [];
  // A comment or an editor appears once, under the first row that has its line, even when a line shows up twice.
  const placed = new Set<string>();
  const claim = (hosts: readonly Anchor[]): { comments: ReviewComment[]; draft?: Draft } => {
    const mine: ReviewComment[] = [];
    for (const comment of comments) {
      if (placed.has(comment.id)) continue;
      if (hosts.some((a) => hostedBy(a, comment))) {
        placed.add(comment.id);
        mine.push(comment);
      }
    }
    let editor: Draft | undefined;
    if (draft && !placed.has('draft') && hosts.some((a) => hostedBy(a, draft))) {
      placed.add('draft');
      editor = draft;
    }
    // The comment being edited is shown as the editor, not as a card as well.
    const shown = editor?.id ? mine.filter((c) => c.id !== editor?.id) : mine;
    return { comments: shown, ...(editor ? { draft: editor } : {}) };
  };
  // A row is marked when any comment's range, or the editor's, covers its line on that side (the edited comment counts once).
  const ranges: Pick<Anchor, 'side' | 'line' | 'endLine'>[] = [
    ...comments.filter((c) => !draft?.id || c.id !== draft.id),
    ...(draft ? [draft] : []),
  ];
  const marked = (hosts: readonly Anchor[]): boolean =>
    hosts.some((h) => ranges.some((a) => covers(a, h.side, h.line)));

  model.hunks.forEach((hunk, h) => {
    out.push({ kind: 'hunk', key: `h${h}`, header: hunk.header, id: hunkId(model.path, hunk.oldStart, hunk.newStart) });
    if (mode === 'unified') {
      hunk.lines.forEach((row, r) => {
        const hosts = row.kind === 'ctx' ? [newAnchor(row), oldAnchor(row)] : [defaultAnchor(row)];
        out.push({
          kind: 'unified',
          key: `h${h}:${r}`,
          row,
          anchor: defaultAnchor(row),
          marked: marked(hosts),
          ...claim(hosts),
        });
      });
    } else {
      hunk.split.forEach((pair, r) => {
        const left = cell(pair.left, 'old');
        const right = cell(pair.right, 'new');
        const hosts = [left?.anchor, right?.anchor].filter((a): a is Anchor => !!a);
        out.push({
          kind: 'split',
          key: `h${h}:${r}`,
          left,
          right,
          markedOld: left ? marked([left.anchor]) : false,
          markedNew: right ? marked([right.anchor]) : false,
          ...claim(hosts),
        });
      });
    }
  });
  return out;
}

/** The model of a `pi.diff` activity (an `edit` patch, or a written file shown as added), for the transcript's rows. */
export function modelFromActivity(content: PiActivityContent<'pi.diff'>): DiffModel {
  const hunks = hunksToModel(content.hunks);
  return {
    path: content.path,
    status: content.written ? 'A' : 'M',
    ...countChanges(hunks),
    binary: false,
    tooLarge: false,
    hunks,
  };
}

/** Comments per file, for the badges of the file list. */
export function countByFile(comments: readonly ReviewComment[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const comment of comments) counts.set(comment.file, (counts.get(comment.file) ?? 0) + 1);
  return counts;
}

export type FindSide = 'unified' | 'old' | 'new';
export interface DiffMatch {
  row: number;
  side: FindSide;
  start: number;
  end: number;
}
export interface DiffFindIndex {
  matches: DiffMatch[];
  byCell: Map<string, DiffMatch[]>;
}
export interface DiffTextPart {
  text: string;
  match?: DiffMatch;
}

/** Literal search over every model row, including rows outside the virtual window. */
export function findInDiff(rows: readonly ViewRow[], query: string, matchCase = false): DiffFindIndex {
  const index: DiffFindIndex = { matches: [], byCell: new Map() };
  if (!query) return index;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(escaped, matchCase ? 'gu' : 'giu');
  const add = (text: string, row: number, side: FindSide): void => {
    const matches = Array.from(text.matchAll(pattern), (match) => ({
      row,
      side,
      start: match.index,
      end: match.index + match[0].length,
    }));
    if (!matches.length) return;
    for (const match of matches) index.matches.push(match);
    index.byCell.set(`${row}:${side}`, matches);
  };
  rows.forEach((row, i) => {
    if (row.kind === 'unified') add(row.row.text, i, 'unified');
    else if (row.kind === 'split') {
      if (row.left) add(row.left.row.text, i, 'old');
      if (row.right) add(row.right.row.text, i, 'new');
    }
  });
  return index;
}

/** Keep code as plain text; user queries and source code never become HTML. */
export function diffTextParts(text: string, matches: readonly DiffMatch[] = [], active?: DiffMatch): DiffTextPart[] {
  if (!matches.length) return [{ text }];
  // Minified lines can contain hundreds of thousands of matches. Bound DOM marks while retaining
  // the complete index and always including the selected occurrence.
  const limit = 200;
  const selected = active ? matches.indexOf(active) : -1;
  const start = Math.max(0, Math.min(selected - limit / 2, matches.length - limit));
  const shown = matches.length > limit ? matches.slice(start, start + limit) : matches;
  const parts: DiffTextPart[] = [];
  let offset = 0;
  for (const match of shown) {
    if (offset < match.start) parts.push({ text: text.slice(offset, match.start) });
    parts.push({ text: text.slice(match.start, match.end), match });
    offset = match.end;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts;
}

/** Scan in navigation order without retaining the other patches. */
export async function nextPatch(
  paths: readonly string[],
  from: string,
  direction: number,
  load: (path: string) => Promise<DiffModel>,
  accept: (model: DiffModel) => boolean,
  signal?: AbortSignal,
) {
  const at = paths.indexOf(from);
  for (let n = 1; n < paths.length; n++) {
    signal?.throwIfAborted();
    const model = await load(paths[(at + n * direction + paths.length) % paths.length]);
    signal?.throwIfAborted();
    if (accept(model)) return model;
  }
  return undefined;
}
