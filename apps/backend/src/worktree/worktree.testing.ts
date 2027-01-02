import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { testDatabase, testDirectory } from '../testing';
import { DatabaseService } from '../db/database.service';
import { MetaRepository } from '../db/meta.repository';
import { type ThreadRow, ThreadsRepository } from '../db/threads.repository';
import type { PiSessionService } from '../pi/pi-session.service';
import type { TrustService } from '../pi/trust.service';
import type { TerminalService } from '../terminal/terminal.service';
import type { OutcomesService } from '../threads/outcomes.service';
import type { ThreadStatusService } from '../threads/thread-status.service';
import { WorktreeService } from './worktree.service';

export let base: string;
export let project: string;
export let db: DatabaseService;
export let meta: MetaRepository;
export let threads: ThreadsRepository;
export let service: WorktreeService;
export let terminals: {
  start: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
};
export let sessions: { has: () => boolean; isStreaming: () => boolean; dispose: ReturnType<typeof vi.fn> };
export let recorder: { recordMerged: ReturnType<typeof vi.fn>; recordPullRequest: ReturnType<typeof vi.fn> };

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    encoding: 'utf8',
  });
export const write = (cwd: string, file: string, text: string): void => {
  mkdirSync(join(cwd, file, '..'), { recursive: true });
  writeFileSync(join(cwd, file), text);
};

export function useWorktree() {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    base = realpathSync(testDirectory('pk-wt-'));
    project = join(base, 'proj');
    mkdirSync(project);
    git(project, 'init', '-q', '-b', 'main');
    write(project, 'a.txt', 'one\n');
    write(project, 'b.txt', 'bee\n');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'first');
    vi.stubEnv('PI_KIT_WORKTREE_ROOT', join(base, 'worktrees'));
    vi.stubEnv('PI_KIT_GH', 'none');
    db = await testDatabase(join(base, 'data'));
    meta = new MetaRepository(db);
    await meta.touchWorkspace(project);
    threads = new ThreadsRepository(db);
    terminals = { start: vi.fn(), write: vi.fn(), kill: vi.fn() };
    sessions = { has: () => false, isStreaming: () => false, dispose: vi.fn() };
    recorder = { recordMerged: vi.fn(), recordPullRequest: vi.fn() };
    service = worktreeService();
  });
}

export function worktreeService() {
  return new WorktreeService(
    new MetaRepository(db),
    threads,
    sessions as unknown as PiSessionService,
    terminals as unknown as TerminalService,
    { useWorktrees: vi.fn() } as unknown as TrustService,
    { touch: vi.fn(), listChanged: vi.fn() } as unknown as ThreadStatusService,
    recorder as unknown as OutcomesService,
  );
}

/** A thread in a worktree, made as `ThreadsService.create` makes it. */
export async function worktreeThread(
  id: string,
  request: Parameters<WorktreeService['create']>[1]['request'] = {},
  title?: string,
): Promise<ThreadRow> {
  const facts = await service.create(project, { threadId: id, ...(title ? { title } : {}), request });
  await threads.insertDraft({
    id,
    sessionPath: join(base, `${id}.jsonl`),
    cwd: facts.path,
    ...(title ? { title } : {}),
    worktree: facts,
  });
  return (await threads.get(id)) as ThreadRow;
}
