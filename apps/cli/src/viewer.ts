import { createHash } from 'node:crypto';
import { styleText } from 'node:util';
import {
  type TUI,
  type Component,
  Input,
  matchesKey,
  sliceByColumn,
  wrapTextWithAnsi,
  truncateToWidth,
  stripTerminalSequences,
  replaceControlCharacters,
} from '@earendil-works/pi-tui';
import {
  buildRows,
  nextPatch,
  approvedReview,
  covers,
  findInDiff,
  spanAnchor,
  lineRange,
  type Anchor,
  type DiffModel,
  type ReviewComment,
  type FileLease,
  type HunkLabelEntry,
  type Cell,
  groupChanges,
  type ChangedFile,
  type ViewRow,
} from '@pi-kit/protocol';

export const clean = (s: string) => stripTerminalSequences(s).split('\n').map(replaceControlCharacters).join('\n');
const fit = (s: string, w: number) => truncateToWidth(s, Math.max(1, w), '…', true);
const cancel = (key: string) => matchesKey(key, 'escape') || matchesKey(key, 'ctrl+c') || matchesKey(key, 'ctrl+d');

export async function overlay<T>(tui: TUI, signal: AbortSignal, make: (close: (result?: T) => void) => Component) {
  signal.throwIfAborted();
  const { promise, resolve } = Promise.withResolvers<T | undefined>();
  const abort = () => resolve(undefined);
  const handle = tui.showOverlay(make(resolve), { width: '98%' });
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await promise;
  } finally {
    signal.removeEventListener('abort', abort);
    handle.hide();
  }
}

export function promptLine(tui: TUI, signal: AbortSignal, title: string, initial = '') {
  return overlay<string>(tui, signal, (close) => {
    const input = new Input();
    input.setValue(clean(initial).replaceAll('\n', ' '));
    input.focused = true;
    input.onSubmit = (value) => {
      if (value.trim()) close(clean(value.trim()));
    };
    return {
      invalidate: () => input.invalidate(),
      render: (w) => [fit(clean(title), w), ...input.render(w), fit('Enter accept · Esc cancel', w)],
      handleInput: (key) => {
        if (cancel(key)) close();
        else input.handleInput(key);
        tui.requestRender();
      },
    };
  });
}

type ReviewContext = { comments: ReviewComment[]; leases: FileLease[]; labels: HunkLabelEntry[] };
type Change = 'source' | 'stage' | 'all' | 'revert' | 'attach';
export function viewDiff(
  tui: TUI,
  signal: AbortSignal,
  initial: DiffModel,
  files: ChangedFile[],
  fetchPatch: (file: string, signal: AbortSignal) => Promise<DiffModel>,
  editor: (text: string) => string,
  persistMark: ((key: string, reviewed: boolean) => Promise<unknown>) | undefined,
  reviewed: Map<string, string>,
  context: ReviewContext,
  show: (s: string) => string,
  editable: 'thread' | 'worktree' | 'outcome' | false,
  readReview: (signal: AbortSignal) => Promise<ReviewContext>,
  save: (comment: ReviewComment, comments: ReviewComment[]) => Promise<void>,
) {
  const { comments } = context;
  let timer: ReturnType<typeof setInterval> | undefined;
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  const load = (file: string) => fetchPatch(file, active);
  return overlay<{ action: Change; file: string }>(tui, signal, (close) => {
    const safe = (s: string) => show(s).replaceAll('\n', ' ');
    const groups = groupChanges(files);
    const paths = groups.flatMap((g) => g.files.map((f) => f.path));
    const folded = new Set<string>();
    const treeRows = () =>
      groups.flatMap((g) => [
        ...(g.dir ? [{ label: (folded.has(g.dir) ? '▸ ' : '▾ ') + g.dir + '/', path: '/' + g.dir }] : []),
        ...(folded.has(g.dir) ? [] : g.files).map((f) => ({
          label: (g.dir ? '  ' : '') + f.path.slice(f.path.lastIndexOf('/') + 1),
          path: f.path,
        })),
      ]);
    let tree = treeRows(),
      cursor = 0,
      allPatches = false,
      collapse = false;
    const summary = (m: Pick<ChangedFile, 'status' | 'added' | 'removed'>) =>
      m.status + ':' + m.added + ':' + m.removed + ':';
    for (const f of files) if (!reviewed.get(f.path)?.startsWith(summary(f))) reviewed.delete(f.path);
    const fingerprint = (m: DiffModel) =>
      summary(m) + (m.reviewKey ?? createHash('sha256').update(JSON.stringify(m)).digest('hex'));
    const validate = (m: DiffModel) => {
      if (m.reviewKey && persistMark) {
        if (m.reviewed) reviewed.set(m.path, fingerprint(m));
        else reviewed.delete(m.path);
      } else if (reviewed.has(m.path) && reviewed.get(m.path) !== fingerprint(m)) reviewed.delete(m.path);
      return m;
    };
    let model = validate(initial),
      models = [model],
      unified = false,
      wrap = false,
      single = false,
      sidebar = files.length > 1,
      focus = false;
    let pos = 0,
      side: Anchor['side'] = 'new',
      page = 1,
      pan = 0,
      busy = false,
      saving = false,
      note = '',
      mark: Anchor | undefined;
    let split = true,
      rail = 0,
      treePos = paths.indexOf(model.path),
      offset = 0;
    let screenRows: number[] = [],
      screenTree: string[] = [];
    const rowsForFile = () =>
      models.flatMap((m) => {
        if (collapse && reviewed.has(m.path))
          return [
            { row: { kind: 'hunk' as const, header: '✓ reviewed · c expand', id: m.path, key: m.path }, model: m },
          ];
        const list = buildRows(
          m,
          unified ? 'unified' : 'split',
          comments.filter((c) => c.file === m.path),
          null,
        );
        if (!list.length) list.push({ kind: 'hunk', header: m.note || 'No text changes', id: m.path, key: m.path });
        return list.map((row) => ({ row, model: m }));
      });
    let items: ReturnType<typeof rowsForFile> = [],
      rows: ViewRow[] = [];
    const finish = (action: Change) => close({ action, file: model.path });
    const cell = (r: ViewRow | undefined, which: Anchor['side']): Cell | null => {
      if (!r || r.kind === 'hunk') return null;
      if (r.kind === 'split') return which === 'old' ? r.left : r.right;
      const line = which === 'old' ? r.row.oldNo : r.row.newNo;
      return line === null ? null : { row: r.row, anchor: { line, side: which, snippet: r.row.text } };
    };
    const current = () => (cell(rows[pos], side) ?? cell(rows[pos], side === 'old' ? 'new' : 'old'))?.anchor;
    function select(i: number) {
      if (!items[i]) return;
      if (items[i].model !== model) {
        matches = [];
        match = -1;
        mark = undefined;
        model = items[i].model;
        treePos = paths.indexOf(model.path);
      }
      pos = i;
      offset = 0;
    }
    function rebuild(anchor?: Anchor) {
      items = rowsForFile();
      rows = items.map((i) => i.row);
      const start = items.findIndex((i) => i.model === model);
      const at = anchor
        ? items.findIndex((i) => i.model === model && cell(i.row, anchor.side)?.anchor.line === anchor.line)
        : -1;
      select(at >= 0 ? at : items[start + 1]?.model === model ? start + 1 : start);
      matches = [];
      match = -1;
      pan = 0;
    }
    let matches = findInDiff([], '').matches,
      match = -1;
    rebuild();
    const heading = (i: number) =>
      rows[i]?.kind === 'hunk' && rows[i + 1]?.kind !== 'hunk' && items[i + 1]?.model === items[i].model;
    const move = (n: number) => {
      if (allPatches && ((pos === rows.length - 1 && n > 0) || (pos <= Number(heading(0)) && n < 0))) {
        const before = n < 0,
          boundary = before ? models[0] : models[models.length - 1];
        const neighbor = paths[paths.indexOf(boundary.path) + Math.sign(n)];
        if (neighbor) return void open(neighbor, true, before);
      }
      let i = Math.max(0, Math.min(rows.length - 1, pos + n));
      while (heading(i)) i += Math.sign(n) || 1;
      select(i < 0 ? Number(heading(0)) : i);
    };
    const jump = (dir: number) => {
      const starts = rows.flatMap((r, i) => (r.kind === 'hunk' ? [i + Number(heading(i))] : []));
      const k = starts.filter((i) => i <= pos).length - 1;
      if (allPatches && (k + dir < 0 || k + dir >= starts.length)) {
        const boundary = dir < 0 ? models[0] : models[models.length - 1];
        const at = paths.indexOf(boundary.path) + dir;
        return void open(paths[(at + paths.length) % paths.length], true, dir < 0);
      }
      if (starts.length) select(starts[(k + dir + starts.length) % starts.length]);
    };
    async function open(path: string, all = false, back = false, prefetched?: DiffModel) {
      if (!path) return;
      busy = true;
      try {
        const index = paths.indexOf(path);
        const window = all ? paths.slice(Math.max(0, index - 1), index + 2) : [path];
        note = 'Loading ' + safe(path);
        tui.requestRender();
        const loaded = await Promise.all(
          window.map(async (file) => {
            const m =
              prefetched?.path === file
                ? prefetched
                : ((all && allPatches && file !== path ? models.find((m) => m.path === file) : undefined) ??
                  (await load(file)));
            if (m.path !== file) throw new Error('Unexpected file in diff.');
            return validate(m);
          }),
        );
        models = loaded;
        allPatches = all;
        model = models[window.indexOf(path)];
        treePos = index;
        focus = false;
        mark = undefined;
        note = '';
        rebuild();
        if (back) select(items.map((i) => i.model).lastIndexOf(model));
      } catch (e) {
        note = safe(e instanceof Error ? e.message : String(e));
      } finally {
        busy = false;
        tui.requestRender();
      }
    }
    function go(path: string) {
      if (path.startsWith('/')) {
        const folder = path.slice(1);
        if (!folded.delete(folder)) folded.add(folder);
        tree = treeRows();
        cursor = tree.findIndex((t) => t.path === path);
        focus = true;
      } else void open(path, allPatches);
    }
    let scan: AbortController | undefined;
    let query = '',
      matchCase = false,
      refreshing = false,
      revision = 0;
    const sync = async () => {
      if (busy || refreshing || mark || focus || signal.aborted) return;
      const at = revision,
        before = models,
        selected = model;
      refreshing = true;
      try {
        const [fresh, latest] = await Promise.all([Promise.all(before.map((m) => load(m.path))), readReview(active)]);
        if (busy || mark || at !== revision || before !== models || selected !== model || active.aborted) return;
        context = latest;
        tui.requestRender();
        const changed = !approvedReview(comments, latest.comments);
        if (
          !changed &&
          fresh.every((m, i) => fingerprint(m) === fingerprint(before[i]) && m.reviewed === before[i].reviewed)
        )
          return;
        const anchor = current();
        comments.splice(0, comments.length, ...latest.comments);
        models = fresh.map(validate);
        model = models[before.indexOf(selected)];
        rebuild(anchor);
        note = 'Review refreshed';
        tui.requestRender();
      } catch {
        if (active.aborted || at !== revision || before !== models || busy) return;
        note = 'Refresh failed · R retry';
        tui.requestRender();
      } finally {
        refreshing = false;
      }
    };
    timer = setInterval(() => void sync(), 8000);
    async function seek(n: number, unreviewed = false) {
      const controller = (scan = new AbortController());
      const scanning = AbortSignal.any([active, controller.signal]);
      busy = true;
      note = unreviewed ? 'Finding next unreviewed patch…' : 'Searching patches…';
      tui.requestRender();
      try {
        const found = await nextPatch(
          paths,
          model.path,
          n,
          (file) => fetchPatch(file, scanning),
          (m) => {
            if (unreviewed) return !!validate(m).hunks.length && !reviewed.has(m.path);
            return !!findInDiff(buildRows(m, unified ? 'unified' : 'split', [], null), query, matchCase).matches.length;
          },
          scanning,
        );
        if (found) {
          if (!unreviewed) collapse = false;
          await open(found.path, allPatches, false, found);
          if (!unreviewed && model.path === found.path) {
            matches = hits();
            match = n > 0 ? -1 : matches.length;
            showHit(n);
          }
        } else if (!unreviewed && matches.length) showHit(n);
        else note = unreviewed ? 'No other unreviewed patches' : 'No matches';
      } catch (e) {
        note = controller.signal.aborted ? 'Search cancelled' : safe(String(e));
      } finally {
        scan = undefined;
        busy = false;
        tui.requestRender();
      }
    }
    async function toggleMark(advance = false) {
      if (model.binary || model.tooLarge || !model.hunks.length) {
        note = 'Open the full diff before marking reviewed.';
        return;
      }
      if (advance && reviewed.has(model.path)) return seek(1, true);
      revision++;
      const value = !reviewed.has(model.path);
      saving = busy = true;
      try {
        if (model.reviewKey && persistMark) await persistMark(model.reviewKey, value);
        if (model.reviewKey) model.reviewed = value;
        if (value) reviewed.set(model.path, fingerprint(model));
        else reviewed.delete(model.path);
        if (collapse) rebuild();
        if (advance) await seek(1, true);
      } catch (e) {
        note = safe(e instanceof Error ? e.message : String(e));
      } finally {
        saving = busy = false;
        tui.requestRender();
      }
    }
    const hits = () => findInDiff(rows, query, matchCase).matches.filter((hit) => items[hit.row].model === model);
    const next = (n: number) => {
      if (!query) return;
      if (!matches.length) matches = hits();
      if (match < 0 && n < 0) match = matches.length;
      if (allPatches && (match + n >= matches.length || match + n < 0)) return seek(n);
      return showHit(n);
    };
    const showHit = (n: number) => {
      if (!matches.length) return;
      match = (match + n + matches.length) % matches.length;
      const hit = matches[match];
      select(hit.row);
      side = hit.side === 'old' || (hit.side === 'unified' && !cell(rows[pos], 'new')) ? 'old' : 'new';
      pan = Math.max(0, hit.start - 8);
      note = 'Match ' + (match + 1) + '/' + matches.length + ' · n / N';
    };
    async function edit(key: string) {
      revision++;
      busy = true;
      try {
        if (key === '/' || key === '?') {
          const q = await promptLine(
            tui,
            signal,
            (key === '?' ? 'Case-sensitive search' : 'Search both sides') + (allPatches ? ' · all files' : ''),
          );
          if (!q) return;
          query = q;
          matchCase = key === '?';
          if (collapse) {
            collapse = false;
            rebuild(current());
          }
          matches = hits();
          match = -1;
          note = 'No matches';
          await next(1);
          return;
        }
        const a = current();
        if (!a || !editable) return;
        const row = rows[pos];
        const existing =
          (key === 'e' || key === 'E') && row.kind !== 'hunk' ? row.comments.find((c) => c.side === a.side) : undefined;
        if (key === 'e' && !existing) {
          note = 'Select the last line of a comment or use /review edit';
          return;
        }
        if (!existing && mark && mark.side !== a.side) {
          note = 'Choose the marked side or press v to clear';
          return;
        }
        const base = existing ?? {
          id: crypto.randomUUID(),
          file: model.path,
          ...spanAnchor(model, mark ?? a, a, true),
        };
        if (existing && show(existing.text) !== existing.text)
          throw new Error('Redacted comment. Use /review edit to replace or /open to edit in desktop.');
        const text =
          key === 'E' || existing?.text.includes('\n')
            ? editor(existing?.text ?? '').trim()
            : await promptLine(
                tui,
                signal,
                (existing ? 'Edit' : 'Comment') + ' · ' + safe(model.path) + ' · ' + base.side + ' ' + lineRange(base),
                existing ? show(existing.text) : '',
              );
        if (!text) return;
        const comment = { ...base, text };
        saving = true;
        tui.requestRender();
        try {
          await save(comment, comments);
        } catch (e) {
          rebuild(a);
          throw e;
        }
        rebuild({ ...a, line: comment.endLine ?? comment.line, side: comment.side });
        side = comment.side;
        mark = undefined;
        note = 'Comment saved · r attach review';
      } catch (e) {
        note = safe(e instanceof Error ? e.message : String(e));
      } finally {
        busy = saving = false;
        tui.requestRender();
      }
    }
    return {
      invalidate: () => undefined,
      render(width) {
        const fullTree = focus && width < 94;
        rail = sidebar && (width >= 94 || focus) ? (fullTree ? width : Math.min(32, Math.floor(width / 4))) : 0;
        const body = Math.max(1, width - rail);
        split = !unified && !single && body >= 64;
        const w = split ? Math.floor((body - 1) / 2) : body;
        page = Math.max(1, (process.stdout.rows ?? 24) - 8);
        const active = current();
        const lease = context.leases.find((l) => l.path === model.path);
        const renderCell = (c: Cell | null, marked: boolean, selected: boolean, same: boolean) => {
          if (!c) return [];
          const { row, anchor } = c;
          const range =
            same &&
            mark &&
            active &&
            mark.side === active.side &&
            covers(
              { ...mark, line: Math.min(mark.line, active.line), endLine: Math.max(mark.line, active.line) },
              anchor.side,
              anchor.line,
            );
          const prefix =
            (selected ? '›' : marked || range ? '●' : ' ') +
            String(anchor.line).padStart(4) +
            (row.kind === 'add' ? ' + ' : row.kind === 'del' ? ' − ' : '   ');
          const text = safe(row.text),
            size = Math.max(1, w - prefix.length);
          const parts = wrap ? wrapTextWithAnsi(text, size) : [sliceByColumn(text, pan, w, true)];
          const color = row.kind === 'add' ? 'green' : row.kind === 'del' ? 'red' : 'white';
          return (parts.length ? parts : ['']).map((part, i) =>
            styleText(
              selected ? ['inverse', color] : marked || range ? ['underline', color] : color,
              fit((i ? ' '.repeat(prefix.length) : prefix) + part, w),
            ),
          );
        };
        const pair = (a = '', b = '') => fit(a, w) + '│' + fit(b, w);
        const lines: string[] = [];
        screenRows = [];
        let center = 0;
        for (let i = Math.max(0, pos - page); i < Math.min(rows.length, pos + page); i++) {
          const r = rows[i],
            m = items[i].model;
          if (i === pos) center = lines.length;
          if (r.kind === 'hunk') {
            const label = context.labels.find((h) => h.id === r.id)?.label;
            lines.push(
              styleText(
                'cyan',
                fit((allPatches ? safe(m.path) + '  ' : '') + (label ? label + ' · ' : '') + safe(r.header), body),
              ),
            );
          } else {
            const a = cell(r, 'old'),
              b = cell(r, 'new');
            const left = renderCell(
              a,
              r.kind === 'split' ? r.markedOld : r.marked,
              i === pos && active?.side === 'old',
              m === model,
            );
            const right = renderCell(
              b,
              r.kind === 'split' ? r.markedNew : r.marked,
              i === pos && active?.side === 'new',
              m === model,
            );
            if (split)
              for (let k = 0; k < Math.max(left.length, right.length); k++) lines.push(pair(left[k], right[k]));
            else lines.push(...((side === 'old' ? a || !b : !b) ? left : right));
            if (i === pos && wrap) {
              offset = Math.min(offset, Math.max(0, lines.length - center - 1));
              center += offset;
            }
          }
          while (screenRows.length < lines.length) screenRows.push(i);
        }
        const top = Math.max(0, Math.min(center - Math.floor(page / 2), lines.length - page));
        screenRows = screenRows.slice(top, top + page);
        const treeAt = focus ? cursor : tree.findIndex((t) => t.path === paths[treePos]);
        const start = Math.max(0, Math.min(treeAt - Math.floor(page / 2), tree.length - page));
        const count = Math.min(page, Math.max(rail ? tree.length : 0, lines.length, 1));
        screenTree = tree.slice(start, start + count).map((t) => t.path);
        const content = Array.from({ length: count }, (_, i) => {
          const item = tree[start + i];
          let label = item ? safe(item.label) : '';
          if (item?.path && !item.path.startsWith('/')) label = (reviewed.has(item.path) ? '✓ ' : '  ') + label;
          const pane = styleText(
            start + i === treeAt ? (focus ? ['inverse', 'cyan'] : 'cyan') : 'dim',
            fit(label, rail - 1),
          );
          return (rail ? pane + '│' : '') + (fullTree ? '' : fit(lines[top + i] ?? '', body));
        });
        const r = rows[pos];
        const cards =
          r && r.kind !== 'hunk'
            ? r.comments.map((c) => c.side + ' ' + lineRange(c) + ' · ' + safe(c.text)).join('  │  ')
            : '';
        return [
          styleText(
            'cyan',
            fit(
              ' Δ ' +
                safe(model.path) +
                '  +' +
                model.added +
                ' −' +
                model.removed +
                (lease ? ' · editing: ' + safe(lease.title) : '') +
                (editable ? '' : ' · read only') +
                (reviewed.has(model.path) ? ' · ✓ reviewed' : '') +
                (wrap ? ' · wrap' : '') +
                (allPatches ? ' · all patches' : ''),
              width,
            ),
          ),
          fit(
            (rail ? fit(' Files ' + (treePos + 1) + '/' + paths.length, rail - 1) + '│' : '') +
              (split
                ? pair(' OLD · before', ' NEW · after')
                : unified
                  ? ' Unified · − old / + new'
                  : ' ' + (active?.side ?? side).toUpperCase() + ' · ← → change side'),
            width,
          ),
          ...content,
          styleText(
            'yellow',
            fit(
              cards || safe(model.note ?? '') || (model.binary || model.tooLarge ? 'Binary or large file · /open' : ''),
              width,
            ),
          ),
          fit((mark ? 'Range from ' + mark.side + ' ' + mark.line + ' · ' : '') + (saving ? 'Saving…' : note), width),
          fit(
            focus
              ? '↑↓ select file · Enter open/fold · Esc return'
              : 'f files · < > file · { } hunk · m reviewed · M mark+next · U next · c collapse · u unified · w wrap · g all · d source',
            width,
          ),
          fit('↑↓ line · ←→ side · / find · ? case · n/N · [ ] pan · Tab one side · b tree · Esc close', width),
          fit(
            editable
              ? 'Enter comment · v range · e edit · E editor · r attach · ' +
                  (editable === 'thread' ? 's stage · ' : '') +
                  (editable === 'outcome' ? '' : 'a stage all · x revert')
              : 'Read only',
            width,
          ),
        ];
      },
      handleInput(key) {
        if (busy) {
          if (scan && cancel(key)) scan.abort();
          else if (!saving && cancel(key)) close();
          return;
        }
        note = '';
        const dir = matchesKey(key, 'up') || key === 'k' ? -1 : matchesKey(key, 'down') || key === 'j' ? 1 : 0;
        if (focus) {
          if (cancel(key) || key === 'f') {
            focus = false;
            treePos = paths.indexOf(model.path);
          } else if (matchesKey(key, 'enter')) go(tree[cursor].path);
          else cursor = Math.max(0, Math.min(tree.length - 1, cursor + dir));
        } else if (cancel(key)) {
          if (mark) mark = undefined;
          else close();
        } else if (dir) move(dir);
        else if (matchesKey(key, 'home') || matchesKey(key, 'end')) {
          const end = matchesKey(key, 'end');
          if (allPatches) void open(paths[end ? paths.length - 1 : 0], true, end);
          else move(end ? rows.length : -rows.length);
        } else if (matchesKey(key, 'pageDown') || matchesKey(key, 'pageUp')) {
          const d = matchesKey(key, 'pageDown') ? 1 : -1;
          if (wrap && screenRows.at(d > 0 ? -1 : 0) === pos && (d > 0 || offset))
            offset = Math.max(0, offset + d * Math.max(1, page - 1));
          else move(d * (wrap ? Math.max(1, new Set(screenRows).size - 1) : page));
        } else if (matchesKey(key, 'left')) side = 'old';
        else if (matchesKey(key, 'right')) side = 'new';
        else if (key === 'u' || matchesKey(key, 'tab')) {
          const anchor = current();
          unified = key === 'u' && !unified;
          single = key === 'u' ? false : !single;
          if (anchor) side = anchor.side;
          rebuild(anchor);
        } else if (key === 'w') {
          wrap = !wrap;
          pan = offset = 0;
        } else if (key === 'b') sidebar = !sidebar;
        else if (key === 'f') {
          focus = sidebar = true;
          cursor = Math.max(
            0,
            tree.findIndex((t) => t.path === model.path),
          );
        } else if (key === 'g') void open(model.path, !allPatches);
        else if (key === 'd') finish('source');
        else if (key === 'm' || key === 'M') void toggleMark(key === 'M');
        else if (key === 'R') void sync();
        else if (key === 'U') void seek(1, true);
        else if (key === 'c') {
          collapse = !collapse;
          rebuild(current());
          note = collapse ? 'Collapse reviewed patches' : 'Show reviewed patches';
        } else if (key === '<' || key === '>')
          go(paths[(treePos + paths.length + (key === '>' ? 1 : -1)) % paths.length]);
        else if (key === '{' || key === '}') jump(key === '}' ? 1 : -1);
        else if (key === '[' || key === ']') {
          wrap = false;
          pan = Math.max(0, pan + (key === ']' ? 12 : -12));
        } else if (key === 'n' || key === 'N') void next(key === 'n' ? 1 : -1);
        else if (key === '/' || matchesKey(key, 'enter') || key === 'e' || key === 'E' || key === '?') void edit(key);
        else if (editable) {
          if (key === 'v') mark = mark ? undefined : current();
          if (key === 's' && editable === 'thread') finish('stage');
          if (key === 'a' && editable !== 'outcome') finish('all');
          if (key === 'x' && editable !== 'outcome') finish('revert');
          if (key === 'r') finish('attach');
        }
        tui.requestRender();
      },
      handleMouse(event) {
        if (!busy) {
          if (event.type === 'wheel') move((event.wheelDelta ?? 0) * 3);
          const i = event.y - 2;
          if (event.type === 'click' && i >= 0) {
            if (event.x < rail) {
              if (screenTree[i]) go(screenTree[i]);
            } else if (rows[screenRows[i]] && rows[screenRows[i]].kind !== 'hunk') {
              focus = false;
              select(screenRows[i]);
              if (split) side = event.x < (event.width + rail) / 2 ? 'old' : 'new';
              if (event.clickCount === 2) void edit('');
            }
          }
        }
        return { handled: true, render: true };
      },
    };
  }).finally(() => {
    lifetime.abort();
    clearInterval(timer);
  });
}
