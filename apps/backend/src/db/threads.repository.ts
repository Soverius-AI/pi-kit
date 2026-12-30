import type { Message } from '@ag-ui/core';
import { ConflictException, Injectable } from '@nestjs/common';
import { redact, type ThreadHarness } from '@pi-kit/protocol';
import { statSync } from 'node:fs';
import { DatabaseService } from './database.service';
import type { SessionProof } from '../pi/session-identity';

export interface PendingCopy {
  id: string;
  staged: string;
  path: string | null;
  proof?: SessionProof;
}

export interface RemovalFile {
  path: string;
  proof: SessionProof;
  /** Private sibling while Git can still refuse removal. */
  held?: string;
}

export type ThreadOrigin = 'app' | 'cli';

export interface PendingImport {
  path: string;
  revision: number;
  digest: string;
  previousDigest: string | null;
}

/** The first user message and the title are text the person typed: key shapes in them are masked before they are kept (the thread list shows them). */
const mask = <T extends string | null | undefined>(text: T): T =>
  typeof text === 'string' ? (redact(text) as T) : text;

export interface PathChange {
  count: number;
  messages?: Message[];
  replaceIndex?: number;
}

export interface PiHistoryAnchor {
  count: number;
  entries: string;
  path: string;
}

export interface ThreadRow {
  deletionFiles?: RemovalFile[];
  publishingCopy?: boolean;
  piFileWritten?: boolean;
  piImportPossible?: boolean;
  deleting?: 'delete' | 'missing';
  id: string;
  sessionPath: string | null;
  harness: ThreadHarness;
  acpSessionId: string | null;
  /** Model and effort of the last prompt by option ID. Never permission modes. */
  acpSettings?: Record<string, string>;
  parkedSessionPath?: string;
  piHistoryCount?: number;
  piAnchor?: PiHistoryAnchor;
  engineRevision?: number;
  /** The project's folder: the main checkout for a thread that runs in a worktree, else the folder pi runs in. */
  cwd: string;
  title: string | null;
  preview: string | null;
  pinned: boolean;
  archived: boolean;
  origin: ThreadOrigin;
  parentSessionPath: string | null;
  messageCount: number;
  createdAt: number;
  lastOpenedAt: number | null;
  updatedAt: number;
  logMtime: number | null;
  forkCount: number;
  forkCountAt: number | null;
  leafId: string | null;
  leafMtime: number | null;
  /** When the user last looked at the thread; null for a thread the CLI made after the app started and nobody opened. */
  seenAt: number | null;
  /** Share of the model's context window in use after the last response, whole percent; null while unknown. */
  contextPct: number | null;
  compactionPercent?: number;
  /** The session file's mtime `contextPct` was measured for. */
  contextAt: number | null;
  /** The first line of the last assistant message, short and redacted, read for the session file as it was at `lastLineAt`. */
  lastLine: string | null;
  lastLineAt: number | null;
  /** The worktree folder pi runs in, while the thread's worktree exists. */
  worktreePath: string | null;
  /** The branch the worktree was created on, and the branch it was cut from and merges back into. */
  branch: string | null;
  baseBranch: string | null;
  /** The folder pi's session file names (the worktree, or, once it was removed, the folder that no longer exists); `cwd` is the project. */
  sessionCwd: string;
  /** The commit the folder was on when the thread started; null for a thread outside a repository or one whose base was not found. */
  baseCommit: string | null;
  /** Where `baseCommit` comes from; null until it was looked at once (`none`: looked, nothing found). */
  baseSource: 'start' | 'estimated' | 'none' | null;
}

interface RawThread {
  publishing_copy?: number;
  pi_file_written: number;
  pi_import_possible: number;
  deleting: ThreadRow['deleting'] | null;
  deletion_files: string | null;
  id: string;
  session_path: string | null;
  acp_agent_id: string | null;
  acp_session_id: string | null;
  acp_settings: string | null;
  parked_session_path: string | null;
  pi_history_count: number;
  parked_pi_anchor: string | null;
  engine_revision: number;
  cwd: string;
  title: string | null;
  preview: string | null;
  pinned: number;
  archived: number;
  origin: ThreadOrigin;
  parent_session_path: string | null;
  message_count: number;
  created_at: number;
  last_opened_at: number | null;
  updated_at: number;
  log_mtime: number | null;
  fork_count: number;
  fork_count_at: number | null;
  leaf_id: string | null;
  leaf_mtime: number | null;
  seen_at: number | null;
  context_pct: number | null;
  compaction_percent: number | null;
  context_at: number | null;
  last_line: string | null;
  last_line_at: number | null;
  worktree_path: string | null;
  branch: string | null;
  project_cwd: string | null;
  base_branch: string | null;
  base_commit: string | null;
  base_source: 'start' | 'estimated' | 'none' | null;
}

const toRow = (r: RawThread): ThreadRow => ({
  ...(r.publishing_copy ? { publishingCopy: true } : {}),
  ...(r.pi_file_written ? { piFileWritten: true } : {}),
  ...(r.pi_import_possible ? { piImportPossible: true } : {}),
  ...(r.deleting ? { deleting: r.deleting } : {}),
  ...(r.deletion_files ? { deletionFiles: JSON.parse(r.deletion_files) } : {}),
  id: r.id,
  sessionPath: r.session_path,
  harness: r.acp_agent_id ? { kind: 'acp', agentId: r.acp_agent_id } : { kind: 'pi' },
  acpSessionId: r.acp_session_id,
  ...(r.acp_settings ? { acpSettings: JSON.parse(r.acp_settings) } : {}),
  ...(r.parked_session_path ? { parkedSessionPath: r.parked_session_path } : {}),
  ...(r.parked_pi_anchor ? { piAnchor: JSON.parse(r.parked_pi_anchor) } : {}),
  ...(r.pi_history_count ? { piHistoryCount: r.pi_history_count } : {}),
  ...(r.engine_revision ? { engineRevision: r.engine_revision } : {}),
  cwd: r.project_cwd ?? r.cwd,
  title: r.title,
  preview: r.preview,
  pinned: r.pinned === 1,
  archived: r.archived === 1,
  origin: r.origin,
  parentSessionPath: r.parent_session_path,
  messageCount: r.message_count,
  createdAt: r.created_at,
  lastOpenedAt: r.last_opened_at,
  updatedAt: r.updated_at,
  logMtime: r.log_mtime,
  forkCount: r.fork_count,
  forkCountAt: r.fork_count_at,
  leafId: r.leaf_id,
  leafMtime: r.leaf_mtime,
  seenAt: r.seen_at,
  contextPct: r.context_pct,
  ...(r.compaction_percent == null ? {} : { compactionPercent: r.compaction_percent }),
  contextAt: r.context_at,
  lastLine: r.last_line,
  lastLineAt: r.last_line_at,
  worktreePath: r.worktree_path,
  branch: r.branch,
  baseBranch: r.base_branch,
  sessionCwd: r.cwd,
  baseCommit: r.base_commit,
  baseSource: r.base_source,
});

/** What a thread keeps about its worktree. */
export interface WorktreeFacts {
  path: string;
  /** Null for a detached worktree: "Create branch here" gives it one. */
  branch: string | null;
  /** The main checkout the worktree belongs to. */
  projectCwd: string;
  /** The branch it was cut from and merges back into. */
  base: string;
}

/** What a reconcile pass knows about a pi session. */
export interface SessionFacts {
  id: string;
  sessionPath: string;
  cwd: string;
  /** pi's `session_info` name. */
  title: string | undefined;
  preview: string;
  parentSessionPath: string | undefined;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * One row per conversation records the current engine, its Pi session if any, sidebar metadata,
 * worktree and base commit. Reconciliation updates only Pi bindings.
 */
const NOT_A_ROOM_THREAD =
  'id NOT IN (SELECT lead_thread_id FROM rooms WHERE lead_thread_id IS NOT NULL) AND id NOT IN (SELECT worker_thread_id FROM room_tasks WHERE worker_thread_id IS NOT NULL) AND id NOT IN (SELECT worker_thread_id FROM room_worker_tasks WHERE worker_thread_id IS NOT NULL) AND id NOT IN (SELECT thread_id FROM room_consult_threads)';

@Injectable()
export class ThreadsRepository {
  constructor(private readonly database: DatabaseService) {}

  private get db() {
    return this.database.db;
  }

  async isRoomThread(id: string, background = false): Promise<boolean> {
    const target = background ? '(SELECT thread_id FROM bg_agents WHERE id = ?)' : '?';
    return !!(await this.db
      .prepare(`SELECT 1 FROM threads WHERE id = ${target} AND NOT (${NOT_A_ROOM_THREAD})`)
      .get(id));
  }

  async get(id: string, visibleOnly = false): Promise<ThreadRow | undefined> {
    const row = (await this.db
      .prepare(
        `SELECT *, EXISTS (SELECT 1 FROM copy_publications WHERE thread_id = threads.id AND session_path IS NOT NULL) AS publishing_copy FROM threads WHERE id = ?${visibleOnly ? ' AND ' + NOT_A_ROOM_THREAD : ''}`,
      )
      .get(id)) as RawThread | undefined;
    return row && toRow(row);
  }

  async getBySessionPath(path: string): Promise<ThreadRow | undefined> {
    const row = (await this.db.prepare('SELECT * FROM threads WHERE session_path = ?').get(path)) as
      RawThread | undefined;
    return row && toRow(row);
  }

  async list(options: { cwd?: string; includeArchived?: boolean } = {}): Promise<ThreadRow[]> {
    const where: string[] = [];
    const args: unknown[] = [];
    if (options.cwd) {
      where.push('COALESCE(project_cwd, cwd) = ?');
      args.push(options.cwd);
    }
    if (!options.includeArchived) where.push('archived = 0');
    where.push(NOT_A_ROOM_THREAD);
    const sql = `SELECT * FROM threads ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY pinned DESC, updated_at DESC`;
    return ((await this.db.prepare(sql).all(...args)) as RawThread[]).map(toRow);
  }

  async all(): Promise<ThreadRow[]> {
    return ((await this.db.prepare('SELECT * FROM threads').all()) as RawThread[]).map(toRow);
  }

  async visible(): Promise<ThreadRow[]> {
    return ((await this.db.prepare(`SELECT * FROM threads WHERE ${NOT_A_ROOM_THREAD}`).all()) as RawThread[]).map(
      toRow,
    );
  }

  /** A thread the app creates: no session file yet, so counts are zero. */
  async insertDraft(thread: {
    id: string;
    sessionPath: string | null;
    harness?: ThreadHarness;
    cwd: string;
    title?: string;
    parentSessionPath?: string;
    worktree?: WorktreeFacts;
    baseCommit?: string | null;
  }): Promise<void> {
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO threads (id, session_path, acp_agent_id, cwd, title, origin, parent_session_path, created_at, last_opened_at, updated_at, seen_at, worktree_path, branch, project_cwd, base_branch, base_commit, base_source)
         VALUES (?, ?, ?, ?, ?, 'app', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        thread.id,
        thread.sessionPath,
        thread.harness?.kind === 'acp' ? thread.harness.agentId : null,
        thread.cwd,
        thread.title ?? null,
        thread.parentSessionPath ?? null,
        now,
        now,
        now,
        now,
        thread.worktree?.path ?? null,
        thread.worktree?.branch ?? null,
        thread.worktree?.projectCwd ?? null,
        thread.worktree?.base ?? null,
        thread.baseCommit ?? null,
        // A thread the app starts has been looked at: its base is HEAD now, or there is none (not a repository).
        thread.baseCommit ? 'start' : 'none',
      );
  }

  /**
   * The row of a session file the app just copied (fork, clone, import) and the display rows it took along, in one
   * transaction. A scan may have indexed the file first as the command line's: the same ID at the same path is claimed
   * for the app. A row of another file under the ID, one being deleted or one on another engine is left alone: false.
   * A `staged` copy is not published yet, so any row under its ID is another thread's; the publication is journaled
   * with the claim (`pendingCopies`).
   */
  async claimCopy(
    {
      staged,
      proof,
      ...thread
    }: {
      id: string;
      sessionPath: string;
      cwd: string;
      parentSessionPath?: string;
      staged?: string;
      proof?: SessionProof;
    },
    display: ReadonlyMap<string, Message[]>,
  ): Promise<boolean> {
    return this.db
      .transaction(async () => {
        if (!(await this.get(thread.id))) await this.insertDraft({ ...thread, baseCommit: null });
        else if (staged) return false;
        else {
          const now = Date.now();
          const { changes } = await this.db
            .prepare(
              `UPDATE threads SET origin = 'app', parent_session_path = COALESCE(?, parent_session_path),
            seen_at = COALESCE(seen_at, ?), last_opened_at = COALESCE(last_opened_at, ?)
           WHERE id = ? AND session_path = ? AND deleting IS NULL AND acp_agent_id IS NULL`,
            )
            .run(thread.parentSessionPath ?? null, now, now, thread.id, thread.sessionPath);
          if (changes !== 1) return false;
        }
        // A copy holds pi history from its first byte.
        await this.db.prepare('UPDATE threads SET pi_file_written = 1 WHERE id = ?').run(thread.id);
        if (staged)
          await this.db
            .prepare('INSERT INTO copy_publications (thread_id, staged_path, session_path,proof) VALUES (?, ?, ?,?)')
            .run(thread.id, staged, thread.sessionPath, proof ? JSON.stringify(proof) : null);
        await this.writeEngineDisplay(thread.id, display);
        return true;
      })
      .immediate();
  }

  /** Remember a failed rollback separately from a claim that still needs to be published. */
  async deferCopyDiscard(id: string, staged: string): Promise<void> {
    await this.db
      .prepare('INSERT OR IGNORE INTO copy_publications (thread_id, staged_path) VALUES (?,?)')
      .run(id, staged);
  }

  /** Copies claimed but not yet published, or whose staged name was not removed yet. */
  async pendingCopies(): Promise<PendingCopy[]> {
    const copies = await this.db
      .prepare('SELECT thread_id AS id, staged_path AS staged, session_path AS path,proof FROM copy_publications')
      .all<{ id: string; staged: string; path: string | null; proof: string | null }>();
    return copies.map(({ proof, ...copy }) => (proof ? { ...copy, proof: JSON.parse(proof) } : copy));
  }

  /** The public file is usable as soon as its identity is verified. Unlinking the private name can wait. */
  async markPublished(id: string): Promise<void> {
    await this.db.prepare('UPDATE copy_publications SET session_path=NULL WHERE thread_id=?').run(id);
  }

  async finishCopy(id: string): Promise<void> {
    await this.db.prepare('DELETE FROM copy_publications WHERE thread_id = ?').run(id);
  }

  async pendingImport(id: string): Promise<PendingImport | undefined> {
    return this.db
      .prepare(
        'SELECT revision, path, digest, previous_digest AS previousDigest FROM pending_pi_imports WHERE thread_id = ?',
      )
      .get<PendingImport>(id);
  }

  /** Commit separately so even a failed binding transaction leaves the file accounted for. */
  async rememberImport(id: string, pending: PendingImport): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT OR REPLACE INTO pending_pi_imports
      (thread_id, revision, path, digest, previous_digest)
      SELECT id, engine_revision, ?, ?, ? FROM threads WHERE id = ? AND engine_revision = ? AND deleting IS NULL`,
      )
      .run(pending.path, pending.digest, pending.previousDigest, id, pending.revision);
    return result.changes === 1;
  }

  async hasActiveAgents(id: string): Promise<boolean> {
    return !!(await this.db
      .prepare("SELECT 1 FROM bg_agents WHERE thread_id = ? AND status IN ('active', 'blocked') LIMIT 1")
      .get(id));
  }

  async deletingThreads(): Promise<ThreadRow[]> {
    return (await this.db.prepare('SELECT * FROM threads WHERE deleting IS NOT NULL').all<RawThread>()).map(toRow);
  }

  async pendingCleanups(): Promise<{ id: string; kind: ThreadHarness['kind'] }[]> {
    return this.db
      .prepare('SELECT thread_id AS id, engine AS kind FROM thread_cleanup')
      .all<{ id: string; kind: ThreadHarness['kind'] }>();
  }

  async finishCleanup(id: string): Promise<void> {
    await this.db.prepare('DELETE FROM thread_cleanup WHERE thread_id = ?').run(id);
  }

  async cleanupPending(id: string, kind?: ThreadHarness['kind']): Promise<boolean> {
    return !!(await this.db
      .prepare('SELECT 1 FROM thread_cleanup WHERE thread_id = ? AND (? IS NULL OR engine = ?)')
      .get(id, kind ?? null, kind ?? null));
  }

  async importProof(id: string, path: string): Promise<string | undefined> {
    return (
      await this.db
        .prepare('SELECT proof FROM deferred_pi_imports WHERE thread_id = ? AND path = ?')
        .get<{ proof: string }>(id, path)
    )?.proof;
  }

  async forgetImportProof(id: string, path: string): Promise<void> {
    await this.db.prepare('DELETE FROM deferred_pi_imports WHERE thread_id = ? AND path = ?').run(id, path);
  }

  async cleanupFiles(id: string): Promise<RemovalFile[]> {
    const row = await this.db
      .prepare('SELECT deletion_files FROM thread_cleanup WHERE thread_id=?')
      .get<{ deletion_files: string | null }>(id);
    return row?.deletion_files ? JSON.parse(row.deletion_files) : [];
  }

  async beginDeletion(
    row: ThreadRow,
    reason: NonNullable<ThreadRow['deleting']>,
    files: RemovalFile[] = [],
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE threads SET deleting = ?, deletion_files = ? WHERE id = ? AND engine_revision = ? AND session_path IS ?
      AND deleting IS ?
      AND NOT EXISTS (SELECT 1 FROM runs WHERE thread_id = threads.id AND status = 'running')`,
      )
      .run(reason, JSON.stringify(files), row.id, row.engineRevision ?? 0, row.sessionPath, row.deleting ?? null);
    return result.changes === 1;
  }

  async cancelDeletion(id: string): Promise<void> {
    await this.db.prepare('UPDATE threads SET deleting = NULL,deletion_files=NULL WHERE id = ?').run(id);
  }

  /** A concurrent run or a different engine selection must not inherit the new binding. */
  async changeEngine(
    row: ThreadRow,
    harness: ThreadHarness,
    path: string | null,
    piCount: number,
    staged?: { display: ReadonlyMap<string, Message[]>; publish: () => void; leafId?: string },
    paths?: Message[][],
    anchor?: PiHistoryAnchor,
  ): Promise<boolean> {
    return this.db
      .transaction(async () => {
        const result = await this.db
          .prepare(
            `UPDATE threads SET parked_session_path = ?, pi_history_count = ?, parked_pi_anchor = ?, engine_revision = engine_revision + 1,
        session_path = ?, acp_agent_id = ?, acp_session_id = NULL, acp_settings = NULL,
        context_pct = NULL, context_at = NULL, log_mtime = NULL, updated_at = ?
       WHERE id = ? AND origin = 'app' AND cwd = ? AND engine_revision = ? AND deleting IS NULL
         AND NOT EXISTS (SELECT 1 FROM bg_agents WHERE thread_id = threads.id AND status IN ('active', 'blocked'))
         AND session_path IS ? AND NOT EXISTS (SELECT 1 FROM runs WHERE thread_id = threads.id AND status = 'running')
         AND ${NOT_A_ROOM_THREAD}`,
          )
          .run(
            path ? null : (row.sessionPath ?? row.parkedSessionPath ?? null),
            piCount,
            path ? null : (JSON.stringify(anchor ?? row.piAnchor) ?? null),
            path,
            harness.kind === 'acp' ? harness.agentId : null,
            Date.now(),
            row.id,
            row.sessionCwd,
            row.engineRevision ?? 0,
            row.sessionPath,
          );
        if (result.changes !== 1) return false;
        if (harness.kind === 'pi')
          await this.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id = ?').run(row.id);
        if (staged) {
          await this.writeEngineDisplay(row.id, staged.display);
          staged.publish();
          if (path && staged.leafId) await this.setLeaf(row.id, staged.leafId, Math.floor(statSync(path).mtimeMs));
        }
        if (paths) await this.replacePaths(row.id, paths);
        return true;
      })
      .immediate();
  }

  async branchPaths(id: string): Promise<Message[][]> {
    const rows = await this.db
      .prepare('SELECT messages_json FROM thread_paths WHERE thread_id = ? ORDER BY position')
      .all<{ messages_json: string }>(id);
    return rows.map(({ messages_json }) => JSON.parse(messages_json) as Message[]);
  }

  private async replacePaths(id: string, paths: Message[][]): Promise<void> {
    await this.db.prepare('DELETE FROM thread_paths WHERE thread_id = ?').run(id);
    const insert = this.db.prepare('INSERT INTO thread_paths(thread_id,position,messages_json) VALUES(?,?,?)');
    for (const [index, path] of paths.entries()) await insert.run(id, index, JSON.stringify(path));
  }

  /** Durably replace the active replay and retire its native session as a single operation. */
  async publishPath<T>(row: ThreadRow, change: PathChange, runId: string | null, write: () => Promise<T>): Promise<T> {
    return this.db
      .transaction(async () => {
        const result = await this.db
          .prepare(
            `UPDATE threads SET acp_session_id = NULL, engine_revision = engine_revision + 1,
          fork_count = ?, updated_at = ?
        WHERE id = ? AND session_path IS NULL AND engine_revision = ? AND acp_session_id IS ? AND deleting IS NULL
          AND NOT EXISTS (SELECT 1 FROM runs WHERE thread_id = threads.id AND status = 'running' AND run_id IS NOT ?)`,
          )
          .run(change.count, Date.now(), row.id, row.engineRevision ?? 0, row.acpSessionId, runId);
        if (!result.changes)
          throw new ConflictException('The conversation changed. Refresh the tree before branching.');
        // Initial import numbers the slots densely. Publication only adds a slot or replaces one
        // under the engine revision checked above, so no other transcript has to be rewritten.
        if (change.messages) {
          const position = change.replaceIndex ?? change.count - 1;
          await this.db
            .prepare(
              `INSERT INTO thread_paths(thread_id,position,messages_json) VALUES(?,?,?)
            ON CONFLICT(thread_id,position) DO UPDATE SET messages_json=excluded.messages_json`,
            )
            .run(row.id, position, JSON.stringify(change.messages));
        }
        return write();
      })
      .immediate();
  }

  async engineDisplay(threadId: string): Promise<Map<string, Message[]>> {
    const rows = await this.db
      .prepare('SELECT entry_id, messages_json FROM thread_engine_display WHERE thread_id = ?')
      .all<{ entry_id: string; messages_json: string }>(threadId);
    return new Map(rows.map((row) => [row.entry_id, JSON.parse(row.messages_json) as Message[]]));
  }

  /** Display rows a fork or clone took along from its source, under the copy's entry IDs. */
  async addEngineDisplay(threadId: string, display: ReadonlyMap<string, Message[]>): Promise<void> {
    await this.db.transaction(() => this.writeEngineDisplay(threadId, display)).immediate();
  }

  private async writeEngineDisplay(threadId: string, display: ReadonlyMap<string, Message[]>): Promise<void> {
    for (const [entry, messages] of display) {
      await this.db
        .prepare('INSERT OR REPLACE INTO thread_engine_display (thread_id, entry_id, messages_json) VALUES (?, ?, ?)')
        .run(threadId, entry, JSON.stringify(messages));
    }
  }

  async bindAcpSession(id: string, agentId: string, sessionId: string): Promise<void> {
    const { changes } = await this.db
      .prepare('UPDATE threads SET acp_session_id = ? WHERE id = ? AND acp_agent_id = ? AND acp_session_id IS NULL')
      .run(sessionId, id, agentId);
    if (changes !== 1) throw new Error('The thread was removed or already has a session.');
  }

  /** Option IDs belong to one agent, so a thread that has moved to another keeps nothing. */
  async setAcpSettings(id: string, agentId: string, settings: Record<string, string>): Promise<void> {
    await this.db
      .prepare('UPDATE threads SET acp_settings = ? WHERE id = ? AND acp_agent_id = ?')
      .run(JSON.stringify(settings), id, agentId);
  }

  /** The base commit of a thread, and where it came from. */
  async setBase(id: string, commit: string | null, source: 'start' | 'estimated' | 'none'): Promise<void> {
    await this.db.prepare('UPDATE threads SET base_commit = ?, base_source = ? WHERE id = ?').run(commit, source, id);
  }

  /** The thread whose worktree is this folder, if any (a session that the pi command line starts in a worktree folder belongs to the same project). */
  async worktreeAt(path: string): Promise<ThreadRow | undefined> {
    const row = (await this.db
      .prepare('SELECT * FROM threads WHERE worktree_path = ? OR (project_cwd IS NOT NULL AND cwd = ?) LIMIT 1')
      .get(path, path)) as RawThread | undefined;
    return row && toRow(row);
  }

  /** The folders that are the worktree of a thread right now. */
  async worktreePaths(): Promise<string[]> {
    return (
      (await this.db.prepare('SELECT DISTINCT worktree_path FROM threads WHERE worktree_path IS NOT NULL').all()) as {
        worktree_path: string;
      }[]
    ).map((r) => r.worktree_path);
  }

  /** The worktree is gone (removed after a merge, or by the user): the thread carries on in its project's folder. */
  async clearWorktree(id: string): Promise<void> {
    await this.db.prepare('UPDATE threads SET worktree_path = NULL WHERE id = ?').run(id);
  }

  /** The thread works in the project's folder for good (a hand off): no worktree, no branch, no base. The session file keeps naming the old folder. */
  async clearWorktreeFully(id: string): Promise<void> {
    await this.db
      .prepare('UPDATE threads SET worktree_path = NULL, branch = NULL, base_branch = NULL WHERE id = ?')
      .run(id);
  }

  /** The thread moved into a worktree of its project (a hand off to a worktree): the session file stays where it is and names the project folder. */
  async setWorktree(id: string, facts: WorktreeFacts): Promise<void> {
    await this.db
      .prepare('UPDATE threads SET worktree_path = ?, branch = ?, project_cwd = ?, base_branch = ? WHERE id = ?')
      .run(facts.path, facts.branch, facts.projectCwd, facts.base, id);
  }

  /** A detached worktree got a branch. */
  async setBranch(id: string, branch: string): Promise<void> {
    await this.db.prepare('UPDATE threads SET branch = ? WHERE id = ?').run(branch, id);
  }

  /** A thread without a message is placed in a worktree: its session is created again in the worktree's folder, so the file and `cwd` change with it. */
  async relocateDraft(id: string, to: { sessionPath: string | null; worktree: WorktreeFacts }): Promise<void> {
    await this.db
      .prepare(
        'UPDATE threads SET session_path = ?, cwd = ?, worktree_path = ?, branch = ?, project_cwd = ?, base_branch = ? WHERE id = ?',
      )
      .run(
        to.sessionPath,
        to.worktree.path,
        to.worktree.path,
        to.worktree.branch,
        to.worktree.projectCwd,
        to.worktree.base,
        id,
      );
  }

  /**
   * Upserts what pi's session list says. A new row is a session the app did not create (`cli`).
   * pinned/archived are ours and never overwritten; the title only changes when pi has a name.
   */
  async upsertFromSession(facts: SessionFacts, seenAt: number | null = null): Promise<'inserted' | 'updated'> {
    return await this.database.db
      .transaction(async () => {
        const existing = await this.get(facts.id);
        if (existing && (existing.deleting || existing.harness.kind !== 'pi')) return 'updated';
        if (!existing) {
          // A session the pi command line started in one of our worktree folders belongs to that worktree's project.
          const sibling = await this.worktreeAt(facts.cwd);
          await this.db
            .prepare(
              `INSERT INTO threads (id, session_path, cwd, title, preview, origin, parent_session_path, message_count, created_at, updated_at, seen_at, worktree_path, branch, project_cwd, base_branch)
           VALUES (?, ?, ?, ?, ?, 'cli', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              facts.id,
              facts.sessionPath,
              facts.cwd,
              mask(facts.title ?? null),
              mask(facts.preview),
              facts.parentSessionPath ?? null,
              facts.messageCount,
              facts.createdAt,
              facts.updatedAt,
              seenAt,
              sibling?.worktreePath ?? null,
              sibling?.branch ?? null,
              sibling ? sibling.cwd : null,
              sibling?.baseBranch ?? null,
            );
          return 'inserted';
        }
        await this.db
          .prepare(
            `UPDATE threads SET session_path = ?, cwd = ?, title = COALESCE(?, title), preview = ?, message_count = ?,
                parent_session_path = COALESCE(?, parent_session_path), updated_at = ? WHERE id = ?`,
          )
          .run(
            facts.sessionPath,
            facts.cwd,
            mask(facts.title ?? null),
            mask(facts.preview),
            facts.messageCount,
            facts.parentSessionPath ?? null,
            facts.updatedAt,
            facts.id,
          );
        return 'updated';
      })
      .immediate();
  }

  async update(id: string, patch: { title?: string | null; pinned?: boolean; archived?: boolean }): Promise<void> {
    const sets: string[] = [];
    const args: unknown[] = [];
    if (patch.title !== undefined) {
      sets.push('title = ?');
      args.push(patch.title);
    }
    if (patch.pinned !== undefined) {
      sets.push('pinned = ?');
      args.push(patch.pinned ? 1 : 0);
    }
    if (patch.archived !== undefined) {
      sets.push('archived = ?');
      args.push(patch.archived ? 1 : 0);
    }
    if (sets.length === 0) return;
    await this.db.prepare(`UPDATE threads SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
  }

  async bindDraft(id: string, expected: string, path: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        'UPDATE threads SET session_path = ? WHERE id = ? AND session_path = ? AND pi_file_written=0 AND deleting IS NULL',
      )
      .run(path, id, expected);
    return result.changes === 1;
  }

  /** The user looked at the thread: no unread dot, no "cli" badge until something changes again. */
  async markSeen(id: string, at = Date.now()): Promise<void> {
    await this.db.prepare('UPDATE threads SET seen_at = ? WHERE id = ?').run(at, id);
  }

  async setCompactionPercent(id: string, percent: number | null): Promise<boolean> {
    const result = await this.db
      .prepare('UPDATE threads SET compaction_percent = ? WHERE id = ? AND acp_agent_id IS NULL AND deleting IS NULL')
      .run(percent, id);
    return result.changes === 1;
  }

  /** The context share after the last response, measured for the session file as it was at `fileMtime`. */
  async setContext(id: string, pct: number | null, fileMtime: number | null): Promise<void> {
    await this.db.prepare('UPDATE threads SET context_pct = ?, context_at = ? WHERE id = ?').run(pct, fileMtime, id);
  }

  /** The last assistant line of the active branch, read for the session file as it was at `fileMtime` (masked like the title and the preview). */
  async setLastLine(id: string, line: string | null, fileMtime: number | null): Promise<void> {
    await this.db
      .prepare('UPDATE threads SET last_line = ?, last_line_at = ? WHERE id = ?')
      .run(mask(line), fileMtime, id);
  }

  async touchOpened(id: string): Promise<void> {
    await this.db.prepare('UPDATE threads SET last_opened_at = ? WHERE id = ?').run(Date.now(), id);
  }

  /** After a run: the session file's new mtime, message count and, if pi just created it, the preview. */
  async recordRunEnd(
    id: string,
    facts: { logMtime: number | null; messageCount: number; preview: string | undefined; lastLine?: string | null },
  ): Promise<void> {
    return await this.database.db
      .transaction(async () => {
        await this.db
          .prepare(
            `UPDATE threads SET log_mtime = ?, message_count = ?, preview = COALESCE(preview, ?), updated_at = ? WHERE id = ?`,
          )
          .run(facts.logMtime, facts.messageCount, mask(facts.preview ?? null), Date.now(), id);
        if (facts.lastLine !== undefined) await this.setLastLine(id, facts.lastLine, facts.logMtime);
      })
      .immediate();
  }

  async setLogMtime(id: string, mtime: number | null): Promise<void> {
    await this.db.prepare('UPDATE threads SET log_mtime = ? WHERE id = ?').run(mtime, id);
  }

  /** The tree's number of extra branches, computed for the session file as it was at `fileMtime`. */
  async setForkCount(id: string, forkCount: number, fileMtime: number | null): Promise<void> {
    await this.db
      .prepare('UPDATE threads SET fork_count = ?, fork_count_at = ? WHERE id = ?')
      .run(forkCount, fileMtime, id);
  }

  /** Where the app moved the leaf, valid while the session file still has `fileMtime` (pi writes no leaf of its own). */
  async setLeaf(id: string, leafId: string | null, fileMtime: number | null): Promise<void> {
    await this.db.prepare('UPDATE threads SET leaf_id = ?, leaf_mtime = ? WHERE id = ?').run(leafId, fileMtime, id);
  }

  /**
   * Removes the thread and everything the app keeps for it, in one transaction. What outlives a thread on purpose: an approved
   * skill draft (the skill exists as a file), the uses of skills (`skill_uses`, history of the skill) and the attendant's
   * activity (`attendant_actions` keeps the title). Background agents stop in `ThreadsService.onDeleting` before their parent goes.
   */
  async delete(id: string, deferred?: { path: string; proof: string }): Promise<void> {
    await this.db.transaction(async () => {
      if (deferred)
        await this.db
          .prepare('INSERT OR REPLACE INTO deferred_pi_imports (thread_id,path,proof) VALUES (?,?,?)')
          .run(id, deferred.path, deferred.proof);
      // Only a lifecycle deletion schedules cleanup. Internal rollbacks of unpublished drafts do not.
      await this.db
        .prepare(
          `INSERT INTO thread_cleanup(thread_id, engine,deletion_files)
        SELECT id, CASE WHEN acp_agent_id IS NOT NULL THEN 'acp' ELSE 'pi' END, deletion_files
        FROM threads WHERE id = ? AND deleting IS NOT NULL`,
        )
        .run(id);
      await this.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM thread_paths WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM thread_engine_display WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM thread_events WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM runs WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM agent_spans WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM thread_outcomes WHERE thread_id = ?').run(id);
      // An approved draft is the record of a skill that exists as a file: it outlives the thread it was learned from.
      await this.db.prepare("DELETE FROM skill_drafts WHERE thread_id = ? AND state <> 'approved'").run(id);
      await this.db.prepare('DELETE FROM thread_dialog_answers WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM review_comments WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM feedback WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM thread_meta WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM thread_suggestions WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM file_leases WHERE thread_id = ?').run(id);
      await this.db.prepare('DELETE FROM threads WHERE id = ?').run(id);
    })();
  }
}
