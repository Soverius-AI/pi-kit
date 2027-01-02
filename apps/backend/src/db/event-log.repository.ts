import { ConflictException, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { BaseEvent } from '@ag-ui/core';
import { DatabaseService } from './database.service';
import { runRecords, threadEvents } from './event-log.schema';
import { RedactionService } from './redaction.service';

export type RunRow = typeof runRecords.$inferSelect;
export type RunStatus = RunRow['status'];
export type MeteredRun = Pick<RunRow, 'runId' | 'startedAt'> & { endedAt: number; sessionPath: string };
export type StoredEvent = Pick<typeof threadEvents.$inferSelect, 'seq' | 'runId' | 'event'>;

/** Async durable replay log. SQLite's partial unique index arbitrates run ownership. */
@Injectable()
export class EventLogRepository {
  private readonly db: DatabaseService['db'];
  private readonly generations = new Map<string, string>();
  private readonly runListeners = new Set<(threadId: string, change: 'start' | 'end') => void>();
  constructor(
    database: DatabaseService,
    @Optional() private readonly redaction?: RedactionService,
  ) {
    this.db = database.db;
  }
  async append(threadId: string, runId: string | null, event: BaseEvent): Promise<number> {
    const result = await this.db
      .prepare('INSERT INTO thread_events(thread_id,run_id,event_json,type) VALUES(?,?,?,?)')
      .run(
        threadId,
        runId,
        JSON.stringify(this.redaction ? await this.redaction.event(threadId, event) : event),
        event.type,
      );
    return Number(result.lastInsertRowid);
  }
  async appendMany(threadId: string, runId: string | null, events: BaseEvent[]): Promise<number[]> {
    const rows = await Promise.all(
      events.map(async (event) => [
        threadId,
        runId,
        JSON.stringify(this.redaction ? await this.redaction.event(threadId, event) : event),
        event.type,
      ]),
    );
    const chunkSize = 500;
    return this.db.transaction(async () => {
      const seqs: number[] = [];
      for (let offset = 0; offset < rows.length; offset += chunkSize) {
        const chunk = rows.slice(offset, offset + chunkSize);
        const inserted = await this.db
          .prepare(
            `INSERT INTO thread_events(thread_id,run_id,event_json,type) VALUES ${chunk.map(() => '(?,?,?,?)').join(',')} RETURNING seq`,
          )
          .all<{ seq: number }>(...chunk.flat());
        seqs.push(...inserted.map((row) => Number(row.seq)).sort((a, b) => a - b));
      }
      return seqs;
    })();
  }
  read(threadId: string): Promise<StoredEvent[]> {
    return this.readAfter(threadId, 0);
  }
  cursor(threadId: string, seq: number): string {
    let generation = this.generations.get(threadId);
    if (!generation) this.generations.set(threadId, (generation = randomUUID()));
    return `${generation}:${seq}`;
  }
  async resolveCursor(threadId: string, cursor: string | undefined): Promise<number | undefined> {
    if (!cursor) return undefined;
    const split = cursor.lastIndexOf(':');
    const seq = Number(cursor.slice(split + 1));
    if (split < 0 || !Number.isSafeInteger(seq) || seq < 0 || cursor !== this.cursor(threadId, seq)) return undefined;
    if (seq === 0) return (await this.count(threadId)) === 0 ? 0 : undefined;
    return (await this.db.prepare('SELECT seq FROM thread_events WHERE thread_id=? AND seq=?').get(threadId, seq))
      ? seq
      : undefined;
  }
  async readAfter(threadId: string, seq: number): Promise<StoredEvent[]> {
    const rows = await this.db
      .prepare(
        'SELECT seq,run_id AS runId,event_json AS event FROM thread_events WHERE thread_id=? AND seq>? ORDER BY seq',
      )
      .all(threadId, seq);
    return (rows as { seq: number; runId: string | null; event: string }[]).map((row) => ({
      ...row,
      event: JSON.parse(row.event) as BaseEvent,
    }));
  }
  /** The thread's newest event only, through the (thread_id, seq) index. */
  async last(threadId: string): Promise<StoredEvent | undefined> {
    const row = (await this.db
      .prepare(
        'SELECT seq,run_id AS runId,event_json AS event FROM thread_events WHERE thread_id=? ORDER BY seq DESC LIMIT 1',
      )
      .get(threadId)) as { seq: number; runId: string | null; event: string } | undefined;
    return row && { ...row, event: JSON.parse(row.event) as BaseEvent };
  }
  async lastSnapshotSeq(threadId: string, before = Number.MAX_SAFE_INTEGER): Promise<number> {
    const row = (await this.db
      .prepare("SELECT MAX(seq) AS seq FROM thread_events WHERE thread_id=? AND type='MESSAGES_SNAPSHOT' AND seq<?")
      .get(threadId, before)) as { seq: number | null } | undefined;
    return row?.seq ?? 0;
  }
  /** Check prompt IDs in the current snapshot, subsequent inputs and saved paths without replaying the log. */
  async hasMessage(threadId: string, id: string): Promise<boolean> {
    const snapshot = await this.lastSnapshotSeq(threadId);
    return !!(await this.db
      .prepare(
        `
      SELECT 1 FROM thread_events e, json_each(e.event_json,
        CASE e.type WHEN 'MESSAGES_SNAPSHOT' THEN '$.messages' ELSE '$.input.messages' END) AS m
      WHERE e.thread_id=? AND e.seq>=? AND e.type IN ('MESSAGES_SNAPSHOT','RUN_STARTED')
        AND json_extract(m.value,'$.id')=?
      UNION ALL
      SELECT 1 FROM thread_paths p, json_each(p.messages_json) AS m
      WHERE p.thread_id=? AND json_extract(m.value,'$.id')=?
      LIMIT 1`,
      )
      .get(threadId, snapshot, id, threadId, id));
  }

  async runsWithEvents(threadId: string): Promise<{ runId: string; firstSeq: number }[]> {
    return (await this.db
      .prepare(
        'SELECT run_id AS runId,MIN(seq) AS firstSeq FROM thread_events WHERE thread_id=? AND run_id IS NOT NULL GROUP BY run_id ORDER BY MIN(seq)',
      )
      .all(threadId)) as { runId: string; firstSeq: number }[];
  }
  async deleteBefore(threadId: string, seq: number): Promise<number> {
    return (await this.db.prepare('DELETE FROM thread_events WHERE thread_id=? AND seq<?').run(threadId, seq)).changes;
  }
  async count(threadId: string): Promise<number> {
    return (
      (
        (await this.db.prepare('SELECT COUNT(*) AS n FROM thread_events WHERE thread_id=?').get(threadId)) as
          { n: number } | undefined
      )?.n ?? 0
    );
  }
  async deleteSeqs(threadId: string, seqs: number[]): Promise<void> {
    if (seqs.length === 0) return;
    // Each async statement crosses the native worker boundary. Delete bounded sets instead
    // of paying a prepare/dispatch/await for every event during a large compaction pass.
    // Keep all chunks in one transaction, including rollback if a later chunk fails.
    const chunkSize = 500;
    await this.db.transaction(async () => {
      for (let offset = 0; offset < seqs.length; offset += chunkSize) {
        const chunk = seqs.slice(offset, offset + chunkSize);
        await this.db
          .prepare(`DELETE FROM thread_events WHERE thread_id=? AND seq IN (${chunk.map(() => '?').join(',')})`)
          .run(threadId, ...chunk);
      }
    })();
  }
  async clear(threadId: string): Promise<void> {
    // Rotate before yielding: cursors issued to writes queued after this clear use the new generation.
    this.generations.delete(threadId);
    await this.db.prepare('DELETE FROM thread_events WHERE thread_id=?').run(threadId);
  }
  /** Held across snapshot application and tree navigation. Already-admitted runs are checked via runsOf. */
  readonly moving = new Set<string>();

  async overlaps(run: RunRow) {
    return !!(await this.db
      .prepare(
        `SELECT 1 FROM runs WHERE thread_id<>? AND (folder=? OR shadow_dir=?)
      AND (status='running' OR (started_at<=? AND (ended_at IS NULL OR ended_at>=?))) LIMIT 1`,
      )
      .get(run.threadId, run.folder, run.shadowDir, run.endedAt, run.startedAt));
  }

  async beginRun(threadId: string, runId: string): Promise<void> {
    if (this.moving.has(threadId)) throw new ConflictException('Wait for turn history to finish.');
    const result = await this.db
      .prepare(
        `INSERT INTO runs(run_id,thread_id,status,started_at) SELECT ?,?,'running',?
      WHERE NOT EXISTS (SELECT 1 FROM threads WHERE id = ? AND deleting IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM thread_cleanup WHERE thread_id = ?)
        AND NOT EXISTS (SELECT 1 FROM copy_publications WHERE thread_id = ? AND session_path IS NOT NULL)`,
      )
      .run(runId, threadId, Date.now(), threadId, threadId, threadId);
    if (!result.changes) {
      const copying = await this.db
        .prepare('SELECT 1 FROM copy_publications WHERE thread_id = ? AND session_path IS NOT NULL')
        .get(threadId);
      throw new ConflictException(copying ? 'This copy is still being published.' : 'This thread is being deleted.');
    }
    this.notifyRun(threadId, 'start');
  }
  async endRun(runId: string, status: Exclude<RunStatus, 'running'>): Promise<void> {
    const row = (
      await this.db
        .prepare('UPDATE runs SET status=?,ended_at=? WHERE run_id=? RETURNING thread_id AS threadId')
        .all(status, Date.now(), runId)
    )[0] as { threadId: string } | undefined;
    if (row) this.notifyRun(row.threadId, 'end');
  }
  onRunChange(listener: (threadId: string, change: 'start' | 'end') => void): () => void {
    this.runListeners.add(listener);
    return () => {
      this.runListeners.delete(listener);
    };
  }
  private notifyRun(threadId: string, change: 'start' | 'end'): void {
    for (const listener of [...this.runListeners]) {
      try {
        listener(threadId, change);
      } catch {
        /* observers cannot break locks */
      }
    }
  }
  async setStartTree(
    runId: string,
    folder: string,
    tree: string | null,
    shadow?: { dir: string; prefix: string },
  ): Promise<void> {
    await this.db
      .prepare('UPDATE runs SET folder=?,start_tree=?,shadow_dir=?,shadow_prefix=? WHERE run_id=?')
      .run(folder, tree, shadow?.dir ?? null, shadow?.prefix ?? null, runId);
  }
  async setEndTree(runId: string, tree: string | null): Promise<void> {
    await this.db.prepare('UPDATE runs SET end_tree=? WHERE run_id=?').run(tree, runId);
  }
  /** A copied or imported transcript has no run windows for its old messages. */
  async completedSince(dayStart: number, after: number, through: number): Promise<MeteredRun[]> {
    return (await this.db
      .prepare(
        `SELECT r.run_id AS runId, r.started_at AS startedAt, r.ended_at AS endedAt,
        t.session_path AS sessionPath
      FROM runs r JOIN threads t ON t.id = r.thread_id
      WHERE r.started_at >= ? AND r.ended_at >= ? AND r.ended_at < ? AND t.deleting IS NULL
      ORDER BY t.session_path, r.started_at`,
      )
      .all(dayStart, after, through)) as MeteredRun[];
  }

  async runsOf(threadId: string): Promise<RunRow[]> {
    return (await this.db
      .prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE thread_id=? ORDER BY rowid`)
      .all(threadId)) as RunRow[];
  }
  async staleRuns(): Promise<RunRow[]> {
    return (await this.db.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE status='running'`).all()) as RunRow[];
  }
  async lastRun(threadId: string): Promise<RunRow | undefined> {
    return (await this.db
      .prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE thread_id=? ORDER BY rowid DESC LIMIT 1`)
      .get(threadId)) as RunRow | undefined;
  }
  async lastRunByThread(): Promise<Map<string, RunRow>> {
    const rows = (await this.db
      .prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE rowid IN (SELECT MAX(rowid) FROM runs GROUP BY thread_id)`)
      .all()) as RunRow[];
    return new Map(rows.map((row) => [row.threadId, row]));
  }
}
const RUN_COLUMNS =
  'run_id AS runId,thread_id AS threadId,status,started_at AS startedAt,ended_at AS endedAt,folder,shadow_dir AS shadowDir,shadow_prefix AS shadowPrefix,start_tree AS startTree,end_tree AS endTree';
