import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionIndex, summarize, titleText } from './session-index';

/** Paths whose `readdir` or `stat` fails with the given code, as on a folder without access or a failing disk. */
const failing = vi.hoisted(() => new Map<string, { call: 'readdir' | 'stat'; code: string }>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const fail = (call: 'readdir' | 'stat', path: unknown) => {
    const failure = failing.get(String(path));
    if (failure?.call === call)
      throw Object.assign(new Error(`${failure.code}: ${call} '${String(path)}'`), { code: failure.code });
  };
  const readdir = actual.readdir as (...args: unknown[]) => Promise<unknown>;
  const stat = actual.stat as (...args: unknown[]) => Promise<unknown>;
  return {
    ...actual,
    readdir: async (path: unknown, ...rest: unknown[]) => {
      fail('readdir', path);
      return await readdir(path, ...rest);
    },
    stat: async (path: unknown, ...rest: unknown[]) => {
      fail('stat', path);
      return await stat(path, ...rest);
    },
  };
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pi-kit-index-'));
});
afterEach(() => {
  failing.clear();
  rmSync(root, { recursive: true, force: true });
});

function writeSession(
  project: string,
  id: string,
  turns: number,
  options: { name?: string; parent?: string } = {},
): string {
  const dir = join(root, 'sessions', `--${project}--`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `2026-10-15T09-00-00.000Z_${id}.jsonl`);
  const lines: unknown[] = [
    {
      type: 'session',
      version: 3,
      id,
      timestamp: '2026-10-15T09:00:00.000Z',
      cwd: `/work/${project}`,
      ...(options.parent ? { parentSession: options.parent } : {}),
    },
  ];
  let parent: string | null = null;
  for (let i = 1; i <= turns; i++) {
    const u = `${id}-u${i}`;
    const a = `${id}-a${i}`;
    lines.push({
      type: 'message',
      id: u,
      parentId: parent,
      timestamp: `2026-10-15T09:${String(i % 60).padStart(2, '0')}:00.000Z`,
      message: {
        role: 'user',
        content: [{ type: 'text', text: `question ${i}` }],
        timestamp: 1_792_000_000_000 + i * 1000,
      },
    });
    lines.push({
      type: 'message',
      id: a,
      parentId: u,
      timestamp: `2026-10-15T09:${String(i % 60).padStart(2, '0')}:30.000Z`,
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: `answer ${i}` },
          { type: 'toolCall', id: 'c', name: 'read', arguments: {} },
        ],
        timestamp: 1_792_000_000_500 + i * 1000,
      },
    });
    parent = a;
  }
  if (options.name)
    lines.push({
      type: 'session_info',
      id: `${id}-n`,
      parentId: parent,
      timestamp: '2026-10-15T10:00:00.000Z',
      name: options.name,
    });
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return path;
}

describe('SessionIndex', () => {
  it('bounds a summary to the statted snapshot even if the file has since grown', async () => {
    const path = writeSession('a', 'aaaa0001', 1);
    const size = statSync(path).size;
    writeSession('a', 'aaaa0001', 3);
    const summary = await summarize(path, new Date(), size);
    expect(summary?.messageCount).toBe(2);
    expect((await summarize(path, new Date()))?.messageCount).toBe(6);
  });

  it('coalesces overlapping list/reconcile scans and permits a new pass afterward', async () => {
    writeSession('a', 'aaaa0001', 2);
    const index = new SessionIndex(() => join(root, 'sessions'));
    const first = index.scan();
    const second = index.scan();
    expect(second).toBe(first);
    expect(await first).toMatchObject({ files: 1, read: 1 });
    const next = index.scan();
    expect(next).not.toBe(first);
    expect(await next).toMatchObject({ files: 1, read: 0 });
  });

  it('reads the same facts as pi’s own listAll()', async () => {
    writeSession('a', 'aaaa0001', 3, { name: 'First' });
    writeSession('a', 'aaaa0002', 1);
    writeSession('b', 'bbbb0001', 5, { parent: '/somewhere/parent.jsonl' });
    writeFileSync(join(root, 'sessions', '--a--', 'broken.jsonl'), 'not json\n');
    const pi = await import('@earendil-works/pi-coding-agent');
    const theirs = await pi.SessionManager.listAll(join(root, 'sessions', '--a--')).then(async (a) => [
      ...a,
      ...(await pi.SessionManager.listAll(join(root, 'sessions', '--b--'))),
    ]);
    const ours = (await new SessionIndex(() => join(root, 'sessions')).scan()).all;
    const key = (id: string) => id;
    const pick = (s: {
      id: string;
      path: string;
      cwd: string;
      name?: string;
      parentSessionPath?: string;
      messageCount: number;
      firstMessage: string;
      created: number | Date;
      modified: number | Date;
    }) => ({
      id: s.id,
      path: s.path,
      cwd: s.cwd,
      name: s.name,
      parent: s.parentSessionPath,
      count: s.messageCount,
      first: s.firstMessage,
      created: +s.created,
      modified: +s.modified,
    });
    expect(ours.map(pick).sort((x, y) => key(x.id).localeCompare(y.id))).toEqual(
      theirs.map(pick).sort((x, y) => key(x.id).localeCompare(y.id)),
    );
  });

  it('reads only new and changed files on the next pass, and forgets deleted ones', async () => {
    const a = writeSession('a', 'aaaa0001', 2);
    writeSession('a', 'aaaa0002', 2);
    const index = new SessionIndex(() => join(root, 'sessions'));
    const first = await index.scan();
    expect(first).toMatchObject({ files: 2, read: 2 });
    expect(await index.scan()).toMatchObject({ files: 2, read: 0, changed: [] });

    writeSession('b', 'bbbb0001', 1);
    const third = await index.scan();
    expect(third.read).toBe(1);
    expect(third.changed.map((s) => s.id)).toEqual(['bbbb0001']);

    // A file that grew (a run appended to it) is read again, an untouched one is not.
    writeSession('a', 'aaaa0001', 4);
    const fourth = await index.scan();
    expect(fourth.changed.map((s) => [s.id, s.messageCount])).toEqual([['aaaa0001', 8]]);

    rmSync(a);
    const fifth = await index.scan();
    expect(fifth.all.map((s) => s.id).sort()).toEqual(['aaaa0002', 'bbbb0001']);
  });

  it('notices a touched file even when its size is unchanged', async () => {
    const path = writeSession('a', 'aaaa0001', 2);
    const index = new SessionIndex(() => join(root, 'sessions'));
    await index.scan();
    const later = new Date(statSync(path).mtimeMs + 5000);
    utimesSync(path, later, later);
    expect((await index.scan()).read).toBe(1);
  });

  it('names a session that opens with skill blocks by the sentence after them (the chips are drawn beside it), or by the invocations when there is no sentence', async () => {
    const path = writeSession('a', 'aaaa0003', 0);
    const block = (name: string) =>
      `<skill name="${name}" location="/s/${name}/SKILL.md">\nReferences are relative to /s/${name}.\n\nDo ${name}.\n</skill>`;
    const user = {
      type: 'message',
      id: 'u1',
      parentId: null,
      timestamp: '2026-10-15T09:01:00.000Z',
      message: {
        role: 'user',
        content: `${block('alpha')}\n\n${block('beta')}\n\nsay hi`,
        timestamp: 1_792_000_001_000,
      },
    };
    writeFileSync(
      path,
      `${JSON.stringify({ type: 'session', version: 3, id: 'aaaa0003', timestamp: '2026-10-15T09:00:00.000Z', cwd: '/work/a' })}\n${JSON.stringify(user)}\n`,
    );
    const [summary] = (await new SessionIndex(() => join(root, 'sessions')).scan()).all;
    expect(summary.firstMessage).toBe('say hi');
    expect(titleText('/skill:alpha /skill:beta')).toBe('/skill:alpha /skill:beta');
    expect(titleText('plain words')).toBe('plain words');
  });

  it('copes with a missing sessions folder', async () => {
    expect(await new SessionIndex(() => join(root, 'nope')).scan()).toEqual({
      all: [],
      changed: [],
      files: 0,
      read: 0,
    });
  });
});

describe('SessionIndex when the file system fails', () => {
  const ids = (summaries: { id: string }[]) => summaries.map((s) => s.id).sort();

  it.each(['EACCES', 'EIO'])(
    'keeps the last good listing of a project folder that fails with %s, and forgets a file deleted from a readable one',
    async (code) => {
      const a1 = writeSession('a', 'aaaa0001', 1);
      writeSession('a', 'aaaa0002', 1);
      const b1 = writeSession('b', 'bbbb0001', 1);
      const index = new SessionIndex(() => join(root, 'sessions'));
      await index.scan();

      failing.set(dirname(a1), { call: 'readdir', code });
      rmSync(b1);
      const blocked = await index.scan();
      expect(ids(blocked.all)).toEqual(['aaaa0001', 'aaaa0002']);
      expect(blocked).toMatchObject({ changed: [], read: 0 });

      // Readable again: the unchanged file is not new, and only now does the one deleted meanwhile go.
      failing.clear();
      rmSync(a1);
      const back = await index.scan();
      expect(ids(back.all)).toEqual(['aaaa0002']);
      expect(back).toMatchObject({ changed: [], read: 0 });
    },
  );

  it('keeps everything while the sessions folder is missing or unreadable, as on a volume that is not mounted', async () => {
    writeSession('a', 'aaaa0001', 1);
    writeSession('b', 'bbbb0001', 1);
    const sessions = join(root, 'sessions');
    const index = new SessionIndex(() => sessions);
    await index.scan();

    renameSync(sessions, join(root, 'unmounted'));
    expect(ids((await index.scan()).all)).toEqual(['aaaa0001', 'bbbb0001']);
    renameSync(join(root, 'unmounted'), sessions);
    failing.set(sessions, { call: 'readdir', code: 'EACCES' });
    const blocked = await index.scan();
    expect(ids(blocked.all)).toEqual(['aaaa0001', 'bbbb0001']);
    expect(blocked.changed).toEqual([]);

    failing.clear();
    expect(await index.scan()).toMatchObject({ changed: [], read: 0, files: 2 });
  });

  it('keeps a file it cannot stat, and drops one that vanished between listing and stat', async () => {
    const a1 = writeSession('a', 'aaaa0001', 1);
    const a2 = writeSession('a', 'aaaa0002', 1);
    const index = new SessionIndex(() => join(root, 'sessions'));
    await index.scan();
    failing.set(a1, { call: 'stat', code: 'EACCES' });
    failing.set(a2, { call: 'stat', code: 'ENOENT' });
    expect(ids((await index.scan()).all)).toEqual(['aaaa0001']);
  });

  it('lists a session once when it moved out of a folder that has become unreadable', async () => {
    const moved = writeSession('a', 'aaaa0001', 1);
    writeSession('a', 'aaaa0002', 1);
    const index = new SessionIndex(() => join(root, 'sessions'));
    await index.scan();
    failing.set(dirname(moved), { call: 'readdir', code: 'EACCES' });
    const target = join(root, 'sessions', '--b--', basename(moved));
    mkdirSync(dirname(target));
    renameSync(moved, target);

    const scan = await index.scan();
    expect(scan.all.map((s) => [s.id, s.path]).sort()).toEqual([
      ['aaaa0001', target],
      ['aaaa0002', join(dirname(moved), basename(moved).replace('aaaa0001', 'aaaa0002'))],
    ]);
    // The move is real: the new path is reported, the session ID is the same, so nothing new appears.
    expect(scan.changed.map((s) => [s.id, s.path])).toEqual([['aaaa0001', target]]);

    failing.clear();
    expect(ids((await index.scan()).all)).toEqual(['aaaa0001', 'aaaa0002']);
  });
});
