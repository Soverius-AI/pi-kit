import { existsSync, realpathSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';

const MAX_FILES = 20;
const MAX_BYTES = 256 * 1024;

/**
 * `@file` in the composer: `session.prompt()` does not expand `@path`, so the composer
 * lists the `@paths` of a message in `forwardedProps.fileRefs` and this turns the ones that name text files
 * inside the thread's folder into the `<file name="...">` blocks pi's CLI puts in front of the prompt. Paths
 * that do not exist, lie outside the folder, are binary or too large are left as plain text for the model to
 * read with its own tools.
 */
export function expandFileRefs(cwd: string, refs: readonly string[]): string {
  let out = '';
  const seen = new Set<string>();
  for (const ref of refs.slice(0, MAX_FILES)) {
    const literal = resolve(cwd, ref.startsWith('~/') ? ref.replace('~', homedir()) : ref);
    if (!isInside(cwd, literal)) continue;
    const range = existsSync(literal) ? null : /^(.+)#L?(\d+)(?:-L?(\d+))?$/.exec(ref);
    const path = range ? literal.slice(0, range[1].length - ref.length) : literal;
    const label = literal;
    if (seen.has(label) || !isInside(cwd, path)) continue;
    try {
      if (!isInside(realpathSync(cwd), realpathSync(path))) continue;
      seen.add(label);
      const stats = statSync(path);
      if (!stats.isFile() || !stats.size || (!range && stats.size > MAX_BYTES)) continue;
      const buffer = range ? readLines(path, Number(range[2]), Number(range[3] ?? range[2])) : readFileSync(path);
      if (!buffer?.length || buffer.length > MAX_BYTES || buffer.includes(0)) continue;
      const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
      out += `<file name="${label}">\n${text}\n</file>\n`;
    } catch {
      // Not a readable file: it stays an ordinary word in the message.
    }
  }
  return out;
}

/** Bound the selected bytes even when the file is larger than a normal attachment. */
function readLines(path: string, first: number, last: number) {
  if (first < 1 || last < first) return;
  const fd = openSync(path, 'r'),
    chunk = Buffer.alloc(64 * 1024),
    parts: Buffer[] = [];
  try {
    let line = 1,
      total = 0;
    for (let n; (n = readSync(fd, chunk)) > 0;) {
      const data = chunk.subarray(0, n);
      if (data.includes(0)) return;
      let start = 0;
      while (line < first) {
        const nl = data.indexOf(10, start);
        if (nl < 0) break;
        line++;
        start = nl + 1;
      }
      if (line < first) continue;
      let end = start;
      while (line <= last) {
        const nl = data.indexOf(10, end);
        if (nl < 0) {
          end = n;
          break;
        }
        line++;
        end = nl + 1;
      }
      total += end - start;
      if (total > MAX_BYTES + 2) return;
      parts.push(Buffer.from(data.subarray(start, end)));
      if (line > last) break;
    }
    const result = Buffer.concat(parts);
    return result.at(-1) === 10 ? result.subarray(0, result.at(-2) === 13 ? -2 : -1) : result;
  } finally {
    closeSync(fd);
  }
}

function isInside(cwd: string, path: string): boolean {
  const rel = relative(cwd, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** The `fileRefs` of a run's `forwardedProps`, if well-formed. */
export function fileRefsOf(input: { forwardedProps?: unknown }): string[] {
  const refs = (input.forwardedProps as { fileRefs?: unknown } | undefined)?.fileRefs;
  return Array.isArray(refs) ? refs.filter((r): r is string => typeof r === 'string' && r.length < 1024) : [];
}
