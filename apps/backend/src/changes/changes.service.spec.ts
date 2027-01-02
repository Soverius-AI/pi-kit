import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ChangesRepository } from '../db/changes.repository';
import { DatabaseService } from '../db/database.service';
import { EventLogRepository } from '../db/event-log.repository';
import type { PiSessionService } from '../pi/pi-session.service';
import { RunSnapshotsService } from '../snapshots/run-snapshots.service';
import type { OutcomesService } from '../threads/outcomes.service';
import type { ThreadsService } from '../threads/threads.service';
import { FolderChangesService } from '../folder-changes/folder-changes.service';
import { ChangesService } from './changes.service';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });

const until = async (done: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 200 && !(await done()); i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

/** The service with a throwaway repository and database, and real snapshots around the thread's runs. */
async function setup(options: { git?: boolean } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pk-changes-')));
  const cwd = join(base, 'project');
  mkdirSync(cwd);
  if (options.git !== false) {
    sh(cwd, 'init', '-q');
    sh(cwd, 'config', 'user.email', 't@example.com');
    sh(cwd, 'config', 'user.name', 'T');
  }
  const database = await DatabaseService.create({ dataDir: join(base, 'data') });
  const log = new EventLogRepository(database);
  const repo = new ChangesRepository(database);
  const sessions = { has: () => true, isStreaming: () => false } as unknown as PiSessionService;
  const threads = { cwdOf: () => cwd } as unknown as ThreadsService;
  let range: { base: string; head: string } | undefined;
  const outcomes = { range: () => range } as unknown as OutcomesService;
  const snapshots = new RunSnapshotsService(
    log,
    { get: () => ({ cwd, worktreePath: null }) } as never,
    new FolderChangesService(),
    {
      dataDir: join(base, 'data'),
    } as never,
  );
  snapshots.onModuleInit();
  const service = new ChangesService(repo, sessions, threads, outcomes, snapshots);
  const write = (rel: string, text: string) => {
    mkdirSync(join(cwd, rel, '..'), { recursive: true });
    writeFileSync(join(cwd, rel), text);
  };
  let runs = 0;
  /** One run of thread t1: the snapshot before it, `work` as pi's edits, the snapshot after it. */
  const run = async (work: () => void) => {
    const id = `r${++runs}`;
    await log.beginRun('t1', id);
    await snapshots.whenStarted('t1');
    work();
    await log.endRun(id, 'finished');
    await until(async () => (await log.runsOf('t1')).find((r) => r.runId === id)?.endTree != null);
  };
  return { cwd, repo, service, write, run, setRange: (r: { base: string; head: string } | undefined) => (range = r) };
}

describe('This thread: what its runs changed, from the snapshots around them', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
    ctx.write('a.ts', 'one\ntwo\nthree\n');
    ctx.write('other.ts', 'o\n');
    sh(ctx.cwd, 'add', '.');
    sh(ctx.cwd, 'commit', '-q', '-m', 'init');
  });

  it('shows later edits only for files changed during the thread and tracks their first run', async () => {
    await ctx.run(() => ctx.write('a.ts', 'one\nTWO\nthree\n'));
    await ctx.run(() => ctx.write('new.ts', 'x\ny\n'));
    ctx.write('a.ts', 'one\nTWO\nthree\nfour\n');
    ctx.write('other.ts', 'changed by hand\n');
    const list = await ctx.service.list('t1', 'thread');
    expect(list.git).toBe(true);
    expect(list.files).toEqual([
      { path: 'a.ts', status: 'M', added: 2, removed: 1, run: 1 },
      { path: 'new.ts', status: 'A', added: 2, removed: 0, run: 2 },
    ]);
    const model = await ctx.service.file('t1', 'thread', 'a.ts');
    expect(model.hunks[0].lines.filter((l) => l.kind !== 'ctx').map((l) => `${l.kind}:${l.text}`)).toEqual([
      'del:two',
      'add:TWO',
      'add:four',
    ]);
  });

  it('leaves out a file that ends up as it started', async () => {
    await ctx.run(() => ctx.write('a.ts', 'changed\n'));
    ctx.write('a.ts', 'one\ntwo\nthree\n'); // the user put it back
    expect((await ctx.service.list('t1', 'thread')).files).toEqual([]);
  });

  it('reverts a file to the snapshot before the thread changed it, and deletes a file the thread created', async () => {
    await ctx.run(() => {
      ctx.write('a.ts', 'one\nTWO\nthree\n');
      ctx.write('new.ts', 'x\n');
    });
    await ctx.service.revert('t1', 'thread', 'a.ts');
    expect(readFileSync(join(ctx.cwd, 'a.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
    await ctx.service.revert('t1', 'thread', 'new.ts');
    expect(existsSync(join(ctx.cwd, 'new.ts'))).toBe(false);
    expect((await ctx.service.list('t1', 'thread')).files).toEqual([]);
    expect(sh(ctx.cwd, 'status', '--porcelain')).toBe('');
  });

  it('has nothing for a thread that never ran here', async () => {
    expect((await ctx.service.list('t1', 'thread')).files).toEqual([]);
    expect((await ctx.service.file('t1', 'thread', 'a.ts')).note).toMatch(/has not changed/);
  });

  it('refuses paths that leave the folder', async () => {
    await expect(ctx.service.revert('t1', 'thread', '../x')).rejects.toThrow(/outside/);
    await expect(ctx.service.file('t1', 'worktree', '/etc/passwd')).rejects.toThrow();
  });
});

describe('Working tree: git diff of the folder', () => {
  it('lists modified, new and deleted files with their counts, and diffs one', async () => {
    const ctx = await setup();
    ctx.write('keep.ts', 'a\nb\n');
    ctx.write('gone.ts', 'x\n');
    ctx.write('src/mod.ts', '1\n2\n3\n');
    sh(ctx.cwd, 'add', '.');
    sh(ctx.cwd, 'commit', '-q', '-m', 'init');
    ctx.write('src/mod.ts', '1\nTWO\n3\n4\n');
    ctx.write('fresh.ts', 'n1\nn2\n');
    execFileSync('rm', [join(ctx.cwd, 'gone.ts')]);

    const list = await ctx.service.list('t1', 'worktree');
    expect(list.files).toEqual([
      { path: 'fresh.ts', status: 'A', added: 2, removed: 0 },
      { path: 'gone.ts', status: 'D', added: 0, removed: 1 },
      { path: 'src/mod.ts', status: 'M', added: 2, removed: 1 },
    ]);
    const mod = await ctx.service.file('t1', 'worktree', 'src/mod.ts');
    expect(mod.hunks[0].lines.filter((l) => l.kind !== 'ctx').map((l) => `${l.kind}:${l.text}`)).toEqual([
      'del:2',
      'add:TWO',
      'add:4',
    ]);
    expect(await ctx.service.file('t1', 'worktree', 'fresh.ts')).toMatchObject({ status: 'A', added: 2 });
    expect(await ctx.service.file('t1', 'worktree', 'gone.ts')).toMatchObject({ status: 'D', removed: 1 });
  });

  it('reverts a modified file to HEAD, removes an untracked one, and stages everything', async () => {
    const ctx = await setup();
    ctx.write('a.ts', 'orig\n');
    sh(ctx.cwd, 'add', '.');
    sh(ctx.cwd, 'commit', '-q', '-m', 'init');
    ctx.write('a.ts', 'changed\n');
    ctx.write('u.ts', 'u\n');

    const note = { id: 'a', file: 'a.ts', side: 'new' as const, line: 1, snippet: 'changed', text: 'revise' };
    const other = { ...note, file: 'u.ts', id: 'u' };
    await ctx.service.putComments('t1', [note, other]);
    await ctx.service.revert('t1', 'worktree', 'a.ts');
    expect(await ctx.service.comments('t1')).toEqual([other]);
    expect(readFileSync(join(ctx.cwd, 'a.ts'), 'utf8')).toBe('orig\n');
    await ctx.service.revert('t1', 'worktree', 'u.ts');
    expect(existsSync(join(ctx.cwd, 'u.ts'))).toBe(false);

    ctx.write('b.ts', 'b\n');
    ctx.write('a.ts', 'again\n');
    expect(await ctx.service.stage('t1', 'worktree')).toEqual({ staged: 2 });
    expect(sh(ctx.cwd, 'diff', '--cached', '--name-only').trim().split('\n').sort()).toEqual(['a.ts', 'b.ts']);
  });

  it('works in a repository without commits, and says there is no working tree outside git', async () => {
    const fresh = await setup();
    fresh.write('first.ts', 'x\n');
    expect((await fresh.service.list('t1', 'worktree')).files).toEqual([
      { path: 'first.ts', status: 'A', added: 1, removed: 0 },
    ]);

    const plain = await setup({ git: false });
    const list = await plain.service.list('t1', 'worktree');
    expect(list).toMatchObject({ git: false, files: [] });
    expect(list.note).toMatch(/need a git repository/);
    expect(await plain.service.list('t1', 'thread')).toMatchObject({ git: false, files: [] });
    await expect(plain.service.stage('t1', 'worktree')).rejects.toThrow(/not a git repository/);
  });
});

describe('Outcome: git diff base..head of the thread outcome', () => {
  /** A base commit, then a commit that modifies, adds and deletes, and a later one that is not part of the range. */
  async function twoCommits() {
    const ctx = await setup();
    ctx.write('keep.ts', 'a\nb\n');
    ctx.write('gone.ts', 'x\n');
    ctx.write('src/mod.ts', '1\n2\n3\n');
    sh(ctx.cwd, 'add', '.');
    sh(ctx.cwd, 'commit', '-q', '-m', 'init');
    const base = sh(ctx.cwd, 'rev-parse', 'HEAD').trim();
    ctx.write('src/mod.ts', '1\nTWO\n3\n4\n');
    ctx.write('fresh.ts', 'n1\nn2\n');
    execFileSync('rm', [join(ctx.cwd, 'gone.ts')]);
    sh(ctx.cwd, 'add', '-A');
    sh(ctx.cwd, 'commit', '-q', '-m', 'the result');
    const head = sh(ctx.cwd, 'rev-parse', 'HEAD').trim();
    ctx.write('later.ts', 'after the outcome\n');
    sh(ctx.cwd, 'add', '-A');
    sh(ctx.cwd, 'commit', '-q', '-m', 'later');
    return { ctx, base, head };
  }

  it('compares the branch merge base with committed HEAD, excluding working files', async () => {
    const { ctx, base } = await twoCommits();
    sh(ctx.cwd, 'branch', 'review-base', base);
    ctx.write('untracked', 'skip');
    const changes = await ctx.service.list('t1', 'base', 'review-base');
    expect(changes.files.map((f) => f.path)).toEqual(['fresh.ts', 'gone.ts', 'later.ts', 'src/mod.ts']);
    expect((await ctx.service.file('t1', 'base', 'later.ts', 'review-base')).added).toBe(1);
    await expect(ctx.service.list('t1', 'base', '../bad')).rejects.toThrow('branch');
  });
  it('lists the files the two commits differ in, with the numbers git gives, and diffs one', async () => {
    const { ctx, base, head } = await twoCommits();
    ctx.setRange({ base, head });
    const list = await ctx.service.list('t1', 'outcome');
    expect(list.source).toBe('outcome');
    expect(list.git).toBe(true);
    expect(list.files).toEqual([
      { path: 'fresh.ts', status: 'A', added: 2, removed: 0 },
      { path: 'gone.ts', status: 'D', added: 0, removed: 1 },
      { path: 'src/mod.ts', status: 'M', added: 2, removed: 1 },
    ]);
    // The same set of files git itself names for base..head, and the later commit is not in it.
    expect(sh(ctx.cwd, 'diff', '--name-only', `${base}..${head}`).trim().split('\n')).toEqual(
      list.files.map((f) => f.path),
    );
    const mod = await ctx.service.file('t1', 'outcome', 'src/mod.ts');
    expect(mod.hunks[0].lines.filter((l) => l.kind !== 'ctx').map((l) => `${l.kind}:${l.text}`)).toEqual([
      'del:2',
      'add:TWO',
      'add:4',
    ]);
    expect(await ctx.service.file('t1', 'outcome', 'fresh.ts')).toMatchObject({ status: 'A', added: 2 });
    expect(await ctx.service.file('t1', 'outcome', 'gone.ts')).toMatchObject({ status: 'D', removed: 1 });
    expect(await ctx.service.file('t1', 'outcome', 'later.ts')).toMatchObject({
      hunks: [],
      note: expect.stringMatching(/did not change/),
    });
  });

  it('says why there is nothing when the thread has no outcome, or the folder is not a repository', async () => {
    const { ctx } = await twoCommits();
    const none = await ctx.service.list('t1', 'outcome');
    expect(none.files).toEqual([]);
    expect(none.note).toMatch(/no outcome yet/);
    expect(await ctx.service.file('t1', 'outcome', 'src/mod.ts')).toMatchObject({
      hunks: [],
      note: expect.stringMatching(/no outcome/),
    });
    const plain = await setup({ git: false });
    expect((await plain.service.list('t1', 'outcome')).git).toBe(false);
  });
});

it('combines commits with working edits against the merge base without double counting', async () => {
  const { cwd, write, service } = await setup();
  write('demo', 'start\n');
  sh(cwd, 'add', '.');
  sh(cwd, 'commit', '-m', 'base');
  sh(cwd, 'branch', 'before');
  write('demo', 'middle\n');
  sh(cwd, 'commit', '-am', 'commit');
  write('demo', 'end\n');
  write('extra', 'new\n');
  const list = await service.list('t1', 'combined', 'before');
  expect(list.files.map((f) => [f.path, f.added, f.removed])).toEqual([
    ['demo', 1, 1],
    ['extra', 1, 0],
  ]);
  expect((await service.file('t1', 'combined', 'demo', 'before')).hunks[0].lines.map((l) => l.text)).toEqual([
    'start',
    'end',
  ]);
  expect((await service.file('t1', 'combined', 'extra', 'before')).added).toBe(1);
});

describe('pending review comments', () => {
  it('merges stale independent writes atomically and rejects stale edits and deletes', async () => {
    const { service, repo } = await setup({ git: false });
    const a = { id: 'a', file: 'x.ts', side: 'new' as const, line: 1, snippet: 'x', text: 'a' };
    const b = { ...a, id: 'b' };
    await Promise.all([service.putComments('t1', [a], []), service.putComments('t1', [b], [])]);
    const both = await service.comments('t1');
    expect(both).toHaveLength(2);
    const c = { ...a, text: 'changed' };
    await service.putComments('t1', [c, b], both);
    await expect(service.putComments('t1', [b], both)).rejects.toThrow(/changed elsewhere/);
    await expect(service.putComments('t1', [{ ...a, text: 'stale' }, b], both)).rejects.toThrow(/changed elsewhere/);
    await repo.clearComments('t1', [b]);
    expect(await service.putComments('t1', [a, b], both)).toEqual([c]);
    expect(await service.putComments('t1', [])).toEqual([c]);
    await expect(service.putComments('t1', [a])).rejects.toThrow(/changed elsewhere/);
  });
  it('are replaced as a whole and come back in order', async () => {
    const ctx = await setup({ git: false });
    const a = { id: 'a', file: 'x.ts', side: 'new' as const, line: 3, endLine: 5, snippet: 's', text: 'one' };
    const b = { id: 'b', file: 'y.ts', side: 'old' as const, line: 1, snippet: 't', text: 'two' };
    await ctx.service.putComments('t1', [b, a]);
    expect(await ctx.service.comments('t1')).toEqual([b, a]);
    await ctx.service.putComments('t1', [a], [b, a]);
    expect(await ctx.service.comments('t1')).toEqual([a]);
    await ctx.repo.clearComments('t1', [a]);
    expect(await ctx.service.comments('t1')).toEqual([]);
  });

  it('clears only unchanged submitted comments in the sending thread', async () => {
    const ctx = await setup({ git: false });
    const sent = { id: 'a', file: 'x.ts', side: 'new' as const, line: 3, snippet: 's', text: 'one' };
    const original = { ...sent, id: 'b', text: 'two' };
    const edited = { ...original, text: 'two, but clearer' };
    const newer = { ...sent, id: 'c', text: 'three' };
    await ctx.service.putComments('t1', [sent, edited, newer]);
    await ctx.service.putComments('t2', [sent]);
    await ctx.repo.clearComments('t1', [{ ...sent, endLine: 5 }, original]);
    expect(await ctx.service.comments('t1')).toEqual([sent, edited, newer]);
    await ctx.repo.clearComments('t1', [sent, original]);
    expect(await ctx.service.comments('t1')).toEqual([edited, newer]);
    expect(await ctx.service.comments('t2')).toEqual([sent]);
  });
});
