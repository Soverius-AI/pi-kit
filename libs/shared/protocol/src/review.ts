import { z } from 'zod';
import { FileStatusSchema } from './diff-model';

/**
 * Changes and review comments: the two sources of the Changes panel, the REST shapes around
 * them, and the structured comment batch that travels with a prompt (`forwardedProps.review`) and is recorded in
 * the pi session as a `custom` entry.
 */

/**
 * "This thread": files touched by `edit` / `write` calls of the thread. "Working tree": `git diff` of the folder. "Outcome": `git diff base..head` of the
 * thread's outcome, committed history that cannot be reverted or staged.
 */
export const ChangeSourceSchema = z.enum(['thread', 'worktree', 'outcome', 'base', 'last', 'combined']);
export type ChangeSource = z.infer<typeof ChangeSourceSchema>;
/** The sources whose files can be reverted and staged: the two that are about the files on disk. */
export const EditableSourceSchema = z.enum(['thread', 'worktree']);
export type EditableSource = z.infer<typeof EditableSourceSchema>;

export const ChangedFileSchema = z
  .object({
    /** Relative to the thread's folder, with `/` separators. */
    path: z.string(),
    status: FileStatusSchema,
    added: z.number().int(),
    removed: z.number().int(),
    binary: z.boolean().optional(),
    /** "This thread": the 1-based number of the thread's run that first changed the file. */
    run: z.number().int().optional(),
    /** "Working tree": the file has unresolved merge conflicts (a sync with the base stopped on it); the viewer shows it with its markers. */
    conflict: z.boolean().optional(),
  })
  .meta({ id: 'ChangedFile' });
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

export const ChangesListSchema = z
  .object({
    source: ChangeSourceSchema,
    cwd: z.string(),
    /** The folder is inside a git work tree (so "Working tree", revert to HEAD and staging exist). */
    git: z.boolean(),
    files: z.array(ChangedFileSchema),
    /** Said above the list ("Not a git repository", "Showing the first 300 files"). */
    note: z.string().optional(),
  })
  .meta({ id: 'ChangesList' });
export type ChangesList = z.infer<typeof ChangesListSchema>;

export const RevertRequestSchema = z
  .object({ file: z.string().min(1), source: EditableSourceSchema, confirm: z.literal(true) })
  .strict()
  .meta({ id: 'RevertRequest' });
export type RevertRequest = z.infer<typeof RevertRequestSchema>;
export const StageRequestSchema = z
  .object({ source: EditableSourceSchema, files: z.array(z.string().min(1)).optional() })
  .strict()
  .meta({ id: 'StageRequest' });
export type StageRequest = z.infer<typeof StageRequestSchema>;
export const OpenPathRequestSchema = z
  .object({ path: z.string().min(1) })
  .strict()
  .meta({ id: 'OpenPathRequest' });
export const OpenPathResultSchema = z
  .object({ opened: z.boolean(), reason: z.string().optional() })
  .meta({ id: 'OpenPathResult' });
export type OpenPathResult = z.infer<typeof OpenPathResultSchema>;

export const ReviewCommentSchema = z
  .object({
    id: z.string().min(1),
    /** Relative to the thread's folder. */
    file: z.string().min(1),
    /** `old` is a line of the file before the change (a removed line), `new` a line of the file now. */
    side: z.enum(['old', 'new']),
    line: z.number().int().min(0),
    /** The last line of a comment that covers a range (inclusive, same side); absent for a single line. */
    endLine: z.number().int().min(0).optional(),
    /** The text of the line (or lines, joined with newlines), so pi (and a reader of the transcript) sees what was meant even after the file moved on. */
    snippet: z.string(),
    text: z.string().min(1),
  })
  .meta({ id: 'ReviewComment' });
export type ReviewComment = z.infer<typeof ReviewCommentSchema>;

/** `forwardedProps.review` of a run, and the `data` of the `pi-kit.review` custom entry. */
export const ReviewBatchSchema = z.object({ comments: z.array(ReviewCommentSchema).min(1).max(200) });
export type ReviewBatch = z.infer<typeof ReviewBatchSchema>;

/** `PUT /api/threads/:id/review-comments`: the whole pending batch (the renderer's state, mirrored). */
export const PutReviewCommentsSchema = z
  .object({ base: z.array(ReviewCommentSchema).max(200).optional(), comments: z.array(ReviewCommentSchema).max(200) })
  .strict()
  .meta({ id: 'PutReviewComments' });

export const REVIEW_ENTRY_TYPE = 'pi-kit.review';

/** Reads `forwardedProps.review`; anything that is not a valid batch is ignored (the prompt still runs). */
export function reviewBatchOf(forwardedProps: unknown): ReviewBatch | undefined {
  const raw = (forwardedProps as { review?: unknown } | undefined)?.review;
  const parsed = ReviewBatchSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** `GET /api/threads/:id/changes?source=` and `.../changes/:file?source=`: `thread` unless said otherwise. */
export const ChangesQuerySchema = z.object({
  source: ChangeSourceSchema.default('thread'),
  base: z.string().min(1).max(255).optional(),
});
export const ReviewMarkSchema = z
  .object({ key: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.boolean() })
  .meta({ id: 'ReviewMark' });
export function branchSource(source: ChangeSource) {
  return source === 'base' || source === 'combined';
}
export function commentSource(source: ChangeSource): source is EditableSource | 'outcome' {
  return editableSource(source) || source === 'outcome';
}

export function editableSource(source: ChangeSource): source is EditableSource {
  return source === 'thread' || source === 'worktree';
}

/** `POST /api/threads/:id/stage`: how many files were staged. */
export const StageResultSchema = z.object({ staged: z.number().int() }).meta({ id: 'StageResult' });
export type StageResult = z.infer<typeof StageResultSchema>;

/**
 * The prompt a batch of review comments becomes: a short preamble and one block per comment, ordered by
 * file and then by line, each with `path:line`, the quoted snippet and the text. The structured batch travels
 * beside it in `forwardedProps.review`, so this text is only what pi (and the model) reads.
 */

/** File first (by path, case-sensitive so the order is the same everywhere), then line, then the old side before the new one. */
export function orderComments(comments: readonly ReviewComment[]): ReviewComment[] {
  return [...comments].sort(
    (a, b) =>
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
      a.line - b.line ||
      (a.side === b.side ? 0 : a.side === 'old' ? -1 : 1) ||
      a.id.localeCompare(b.id),
  );
}

// Approval is for the exact contents shown, independent of presentation order.
export function approvedReview(shown: readonly ReviewComment[] | undefined, current: readonly ReviewComment[]) {
  if (!shown || shown.length !== current.length) return;
  const snapshot = orderComments(shown);
  const latest = orderComments(current);
  if (snapshot.every((c, i) => c.id === latest[i].id && sameComment(c, latest[i])))
    return snapshot.map((c) => ({ ...c }));
  return undefined;
}

export function lineRange({ line, endLine }: Pick<ReviewComment, 'line' | 'endLine'>, separator = '–') {
  return endLine && endLine > line ? line + separator + endLine : String(line);
}
export const commentCount = (n: number) => n + (n === 1 ? ' comment' : ' comments');

/** `path:line`, or `path:line-endLine` for a range, with the side spelled out for a comment on lines the change removed. */
export function commentRef(comment: Pick<ReviewComment, 'file' | 'line' | 'side'> & { endLine?: number }): string {
  const range = comment.endLine !== undefined && comment.endLine > comment.line;
  const where = lineRange(comment, '-');
  return `${comment.file}:${where}${comment.side === 'old' ? (range ? ' (removed lines, as they were before the change)' : ' (removed line, as it was before the change)') : ''}`;
}

function quote(snippet: string): string {
  const lines = snippet.replace(/\s+$/, '').split('\n');
  return lines.map((line) => `> ${line}`.replace(/\s+$/, '')).join('\n');
}

export function buildReviewMessage(comments: readonly ReviewComment[]): string {
  const ordered = orderComments(comments);
  const files = new Set(ordered.map((c) => c.file)).size;
  const count = ordered.length;
  const preamble = `I reviewed your changes and left ${commentCount(count)} on ${files} ${files === 1 ? 'file' : 'files'}. Please address each one.`;
  const blocks = ordered.map((comment) => {
    const parts = [commentRef(comment)];
    if (comment.snippet.trim()) parts.push(quote(comment.snippet));
    parts.push(comment.text.trim());
    return parts.join('\n');
  });
  return [preamble, ...blocks].join('\n\n');
}

export function groupChanges(files: readonly ChangedFile[]) {
  const groups = new Map<string, ChangedFile[]>();
  for (const file of files) {
    const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    groups.set(dir, [...(groups.get(dir) ?? []), file]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([dir, list]) => ({ dir, files: list }));
}

/** Preserve independent edits and retain the saved value of conflicting IDs. */
export function mergeReview(
  existing: readonly ReviewComment[],
  base: readonly ReviewComment[],
  comments: readonly ReviewComment[],
) {
  let conflict = '';
  const byId = (rows: readonly ReviewComment[]) => new Map(rows.map((c) => [c.id, c]));
  const current = byId(existing);
  const before = byId(base),
    after = byId(comments);
  if (before.size !== base.length || after.size !== comments.length)
    return { comments: [...existing], conflict: 'Duplicate review ID.' };
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const prev = before.get(id),
      next = after.get(id),
      saved = current.get(id);
    if (sameComment(prev, next) || sameComment(saved, next)) continue;
    if (!sameComment(saved, prev)) {
      conflict = 'Review changed elsewhere. Review the refreshed comments before retrying.';
      continue;
    }
    if (next) current.set(id, next);
    else current.delete(id);
  }

  return { comments: [...current.values()], conflict };
}

const sameComment = (a?: ReviewComment, b?: ReviewComment) =>
  a === b ||
  (!!a &&
    !!b &&
    a.file === b.file &&
    a.side === b.side &&
    a.line === b.line &&
    a.endLine === b.endLine &&
    a.snippet === b.snippet &&
    a.text === b.text);
