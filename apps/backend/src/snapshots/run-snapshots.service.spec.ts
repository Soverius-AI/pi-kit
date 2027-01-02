import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testDatabase, testDirectory } from '../testing';
import { DatabaseService } from '../db/database.service';
import { AgentSpansRepository } from '../db/agent-spans.repository';
import { EventLogRepository } from '../db/event-log.repository';
import { type PathBatch, FolderChangesService } from '../folder-changes/folder-changes.service';
import { RunSnapshotsService, START_WAIT_MS } from './run-snapshots.service';

let base: string;
let folder: string;
let db: DatabaseService;
let log: EventLogRepository;
let watch: FolderChangesService;
let snapshots: RunSnapshotsService;
let published: PathBatch[];

const until = async (done: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 200 && !(await done()); i++) await delay(10);
};

function createSnapshots({
  get = async () => ({ cwd: folder, worktreePath: null }),
  isStreaming,
  spans,
}: {
  get?: (id: string) => unknown;
  isStreaming?: () => boolean;
  spans?: AgentSpansRepository;
} = {}) {
  const sessions = isStreaming && { has: () => true, isStreaming };
  const service = new RunSnapshotsService(
    log,
    { get } as never,
    watch,
    { dataDir: join(base, 'data') } as never,
    sessions as never,
    spans,
  );
  service.onModuleInit();
  return service;
}

function replaceSnapshots(options: Parameters<typeof createSnapshots>[0]) {
  snapshots.onModuleDestroy();
  snapshots = createSnapshots(options);
}

async function beginRun(threadId: string, runId: string) {
  await log.beginRun(threadId, runId);
  await snapshots.whenStarted(threadId);
}

function start(git = true): void {
  folder = join(base, git ? 'repo' : 'plain');
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.ts'), 'one\n');
  if (git) {
    execFileSync('git', ['init', '-q'], { cwd: folder });
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'],
      { cwd: folder },
    );
  }
  snapshots = createSnapshots();
  watch.subscribe(folder, (batch) => {
    published.push(batch);
  });
}

async function firstRun() {
  start();
  await beginRun('t1', 'r1');
}

beforeEach(async () => {
  base = realpathSync(testDirectory('pk-run-snapshots-'));
  db = await testDatabase(join(base, 'data'));
  log = new EventLogRepository(db);
  watch = new FolderChangesService();
  published = [];
});
afterEach(() => {
  snapshots.onModuleDestroy();
});

describe('RunSnapshotsService', () => {
  it('snapshots the folder around a run and tells the panels which files the run changed', async () => {
    await firstRun();
    expect((await log.runsOf('t1'))[0]).toMatchObject({ folder, startTree: expect.stringMatching(/^[0-9a-f]{40}$/) });
    writeFileSync(join(folder, 'a.ts'), 'two\n');
    writeFileSync(join(folder, 'b.ts'), 'new\n');
    await log.endRun('r1', 'finished');
    await until(() => published.length > 0);
    expect((await log.runsOf('t1'))[0].endTree).toMatch(/^[0-9a-f]{40}$/);
    expect(published).toEqual([{ paths: ['a.ts', 'b.ts'], overflow: false, headMoved: false, at: expect.any(Number) }]);
  });

  it('blocks competing runs, ignores unattributed changes and refuses ambiguous snapshots', async () => {
    start();
    snapshots.moving.add('t1');
    await expect(log.beginRun('t1', 'competing')).rejects.toThrow('history');
    snapshots.moving.delete('t1');
    await beginRun('t1', 'r1');
    const at = Date.now();
    writeFileSync(join(folder, 'a.ts'), 'new');
    await log.endRun('r1', 'finished');
    expect((await snapshots.turnDelta('t1', folder, at, [at], []))?.files).toEqual([]);
    await expect(snapshots.turnDelta('t1', folder, at, [at, at], ['a.ts'])).rejects.toThrow('Several prompts');
    await delay(5);
    await beginRun('t1', 'r2');
    await log.endRun('r2', 'finished');
    await expect(snapshots.turnDelta('t1', folder, at, [at], ['a.ts'])).rejects.toThrow('multiple runs');
  });

  it('blocks restoring overlapping work in a shared folder', async () => {
    await firstRun();
    await beginRun('t2', 'r2');
    const at = Date.now();
    writeFileSync(join(folder, 'a.ts'), 'new');
    await log.endRun('r2', 'finished');
    await log.endRun('r1', 'finished');
    await expect(snapshots.turnDelta('t1', folder, at, [at], ['a.ts'])).rejects.toThrow('Another thread');
  });

  it('counts what a background agent changed in the thread’s folder between runs as the thread’s', async () => {
    start();
    const spans = new AgentSpansRepository(db);
    replaceSnapshots({ spans });
    await beginRun('t1', 'r1');
    writeFileSync(join(folder, 'by-pi.ts'), 'x\n');
    await log.endRun('r1', 'finished');
    await until(() => published.length > 0);
    // The thread is idle; its agent works in the folder.
    await snapshots.agentStarted('agent-1', 't1', folder);
    writeFileSync(join(folder, 'by-agent.ts'), 'x\n');
    // While it works, what it changed so far counts.
    expect((await snapshots.runChanges('t1')).map((c) => c.path)).toEqual(['by-pi.ts', 'by-agent.ts']);
    snapshots.agentEnded('agent-1');
    await until(() => published.length > 1);
    expect(published[1].paths).toEqual(['by-agent.ts']);
    // A hand edit after the agent stopped is nobody's.
    writeFileSync(join(folder, 'by-hand.ts'), 'x\n');
    const changes = await snapshots.runChanges('t1');
    expect(changes.map((c) => ({ path: c.path, run: c.run }))).toEqual([
      { path: 'by-pi.ts', run: 1 },
      { path: 'by-agent.ts', run: undefined },
    ]);
    expect((await snapshots.threadChanges('t1', folder))?.files.map((c) => c.path)).toEqual([
      'by-pi.ts',
      'by-agent.ts',
    ]);
    // More work right after it finished, while its end snapshot is still being taken: a stretch of its own.
    await snapshots.agentStarted('agent-1', 't1', folder);
    snapshots.agentEnded('agent-1');
    await snapshots.agentStarted('agent-1', 't1', folder);
    expect((await spans.ofThread('t1')).map((span) => span.endTree === null)).toEqual([false, false, true]);
    writeFileSync(join(folder, 'by-agent-again.ts'), 'x\n');
    snapshots.agentEnded('agent-1');
    expect((await snapshots.runChanges('t1')).map((c) => c.path)).toContain('by-agent-again.ts');
  });

  it('keeps no snapshots outside a git work tree, and a run there ends with a full refresh', async () => {
    start(false);
    await beginRun('t1', 'r1');
    expect((await log.runsOf('t1'))[0]).toMatchObject({ folder, startTree: null });
    await log.endRun('r1', 'finished');
    await until(() => published.length > 0);
    expect(published).toEqual([{ paths: [], overflow: true, headMoved: false, at: expect.any(Number) }]);
    expect(await snapshots.threadChanges('t1', folder)).toBeUndefined();
  });

  it('reads each run in the folder it worked in: a worktree that was merged back and removed keeps what its runs changed', async () => {
    await firstRun();
    writeFileSync(join(folder, 'b.ts'), 'new\n');
    await log.endRun('r1', 'finished');
    await until(() => published.length > 0);
    // The thread's folder is now another one (the project); the run's folder still has its snapshots.
    const project = join(base, 'project');
    mkdirSync(project);
    expect(await snapshots.threadChanges('t1', project)).toBeUndefined();
    expect(await snapshots.runChanges('t1')).toEqual([
      { path: 'b.ts', before: expect.stringMatching(/^[0-9a-f]{40}$/), run: 1, at: expect.any(Number), status: 'A' },
    ]);
  });

  it('keeps no "before" when the snapshot took longer than the run waited for it', async () => {
    start();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      let capturing = false;
      const slow = {
        capture: () => {
          capturing = true;
          return new Promise<string>((resolve) => setTimeout(() => resolve('f'.repeat(40)), START_WAIT_MS + 5000));
        },
      };
      vi.spyOn(snapshots, 'shadow').mockResolvedValue(slow as never);
      await log.beginRun('t1', 'r1');
      let started = false;
      void snapshots.whenStarted('t1').then(() => (started = true));
      await until(() => capturing);
      expect(capturing).toBe(true);
      await vi.advanceTimersByTimeAsync(START_WAIT_MS);
      expect(started).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      await until(async () => (await log.runsOf('t1'))[0]?.folder != null);
      expect((await log.runsOf('t1'))[0]).toMatchObject({ folder, startTree: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves out a run whose snapshot is gone instead of failing', async () => {
    await firstRun();
    await log.setStartTree('r1', folder, '0'.repeat(40));
    await log.endRun('r1', 'finished');
    await until(() => published.length > 0);
    expect((await snapshots.threadChanges('t1', folder))?.files).toEqual([]);
    expect(await snapshots.runChanges('t1')).toEqual([]);
  });

  it('reads a run whose worktree was removed, from where the run said its snapshots are', async () => {
    start();
    const worktree = join(base, 'wt');
    execFileSync('git', ['worktree', 'add', '-q', worktree, '-b', 'wt'], { cwd: folder });
    replaceSnapshots({ get: async () => ({ cwd: worktree, worktreePath: null }) });
    await beginRun('w1', 'rw');
    writeFileSync(join(worktree, 'made.ts'), 'x\n');
    await log.endRun('rw', 'finished');
    await until(async () => (await log.runsOf('w1'))[0]?.endTree != null);
    execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: folder });
    const fresh = new RunSnapshotsService(log, { get: async () => undefined } as never, watch, {
      dataDir: join(base, 'data'),
    } as never);
    expect((await fresh.runChanges('w1')).map((c) => c.path)).toEqual(['made.ts']);
  });

  it('gives paths relative to each folder, also when a root and a subfolder share the same snapshots', async () => {
    start();
    mkdirSync(join(folder, 'src'));
    const sub = join(folder, 'src');
    replaceSnapshots({ get: (id) => ({ cwd: id === 'root' ? folder : sub, worktreePath: null }) });
    await log.beginRun('root', 'r-root');
    await log.beginRun('sub', 'r-sub');
    await snapshots.whenStarted('root');
    await snapshots.whenStarted('sub');
    writeFileSync(join(sub, 'a.ts'), 'x\n');
    await log.endRun('r-root', 'finished');
    await log.endRun('r-sub', 'finished');
    expect((await snapshots.runChanges('root')).map((c) => c.path)).toEqual(['src/a.ts']);
    expect((await snapshots.runChanges('sub')).map((c) => c.path)).toEqual(['a.ts']);
  });

  it('takes the folder as the previous run left it as the "before" of a turn pi started by itself', async () => {
    await firstRun();
    await log.endRun('r1', 'finished');
    await until(async () => (await log.runsOf('t1'))[0]?.endTree != null);
    replaceSnapshots({ isStreaming: () => true });
    // pi already wrote this before the run could be followed.
    writeFileSync(join(folder, 'early.ts'), 'x\n');
    await beginRun('t1', 'r2');
    const [first, second] = await log.runsOf('t1');
    expect(second.startTree).toBe(first.endTree);
    await log.endRun('r2', 'finished');
    expect((await snapshots.runChanges('t1')).map((c) => c.path)).toEqual(['early.ts']);
  });

  it('snapshots a thread the request itself creates, as soon as its row exists', async () => {
    start();
    let row: { cwd: string; worktreePath: null } | undefined;
    replaceSnapshots({ get: () => row });
    await log.beginRun('new', 'r1');
    // The run prepares the thread (its row appears), then waits for the snapshot before pi gets the prompt.
    setTimeout(() => (row = { cwd: folder, worktreePath: null }), 30);
    await snapshots.whenStarted('new');
    expect((await log.runsOf('new'))[0]?.startTree).toMatch(/^[0-9a-f]{40}$/);
    writeFileSync(join(folder, 'first.ts'), 'x\n');
    await log.endRun('r1', 'finished');
    expect((await snapshots.runChanges('new')).map((c) => c.path)).toEqual(['first.ts']);
  });

  it('gives a turn pi started right after a run the end snapshot that run is still taking as its "before"', async () => {
    start();
    let streaming = false;
    replaceSnapshots({ isStreaming: () => streaming });
    await beginRun('t1', 'r1');
    await log.endRun('r1', 'finished');
    // At once: r1's end snapshot is still being taken.
    streaming = true;
    await log.beginRun('t1', 'r2');
    await until(async () => (await log.runsOf('t1'))[1]?.startTree != null);
    const [first, second] = await log.runsOf('t1');
    expect(second.startTree).toBe(first.endTree);
    writeFileSync(join(folder, 'turn.ts'), 'x\n');
    await log.endRun('r2', 'finished');
    expect((await snapshots.runChanges('t1')).map((c) => c.path)).toEqual(['turn.ts']);
  });

  it('lets a run start at once when nothing is being snapshotted', async () => {
    start();
    await expect(snapshots.whenStarted('nobody')).resolves.toBeUndefined();
  });
});
