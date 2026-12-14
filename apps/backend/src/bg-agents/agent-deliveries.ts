import { Logger } from '@nestjs/common';
import type { DatabaseService } from '../db/database.service';
import type { ReportMessage, ThreadHost } from './thread-host';

/** What must still hold when a kept message goes out; a message whose guard no longer holds is dropped, never sent late. */
export type DeliveryGuard =
  | { kind: 'report'; text: string }
  | { kind: 'question'; questionId: string }
  | { kind: 'end'; status: 'done' | 'failed'; finishedAt: number };

export interface PendingDelivery {
  threadId: string;
  message: ReportMessage;
  guard: DeliveryGuard | null;
}

type Send = ThreadHost['deliver'];

export interface DeliveryPorts {
  /** Runs `work` behind the thread's delivery gate: now, or kept while a deletion holds the thread (run if it is refused, dropped if it commits). */
  gate(threadId: string, work: () => Promise<void>): Promise<void>;
  /** Whether the message is still news. */
  current(delivery: PendingDelivery): Promise<boolean>;
  /** Hands the message to the parent's Pi session for a retry that has no sender of its own (after a restart). */
  send: Send;
}

interface Row {
  agent_id: string;
  ref: string;
  thread_id: string;
  message_json: string;
  guard_json: string | null;
}

const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;

const toDelivery = (row: Row): PendingDelivery => ({
  threadId: row.thread_id,
  message: JSON.parse(row.message_json) as ReportMessage,
  guard: row.guard_json ? (JSON.parse(row.guard_json) as DeliveryGuard) : null,
});

/**
 * The outbox of the messages agents send their parents. A message is written before anyone tries to hand it over and settled only once
 * Pi took it or it stopped being news; a failed handoff stays pending and is retried (now and then, and at the next start) while its
 * parent lives. A committed deletion of the parent drops it (`0034_agent_deliveries.sql`).
 */
export class AgentDeliveries {
  private readonly logger = new Logger(AgentDeliveries.name);
  /** Deliveries being handed over by this process, so a retry and a kept delivery do not send one twice. */
  private readonly inflight = new Set<string>();
  /** The sender each delivery was posted with (its run policy), for retries in this process. */
  private readonly senders = new Map<string, Send>();
  private timer: NodeJS.Timeout | undefined;
  private delay = RETRY_FIRST_MS;
  private running = false;
  private flushing: Promise<void> | undefined;

  constructor(
    private readonly database: DatabaseService,
    private readonly ports: DeliveryPorts,
  ) {}

  private get db() {
    return this.database.db;
  }

  /** Delivers what the last process left pending, and retries what fails from now on. */
  start(): Promise<void> {
    this.running = true;
    return this.flush();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /**
   * Keeps the message, then hands it over through the gate; resolves without waiting for a parent that cannot take it yet. A message
   * posted again (a handler that runs again) is the same message: sent once, never again once settled. A deleted parent takes nothing.
   */
  async post(threadId: string, message: ReportMessage, guard: DeliveryGuard | null, send?: Send): Promise<void> {
    const { agentId, ref } = message.details;
    const inserted = await this.db
      .prepare(
        `INSERT OR IGNORE INTO agent_deliveries (agent_id, ref, thread_id, message_json, guard_json, created_at)
         SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?)`,
      )
      .run(agentId, ref, threadId, JSON.stringify(message), guard ? JSON.stringify(guard) : null, Date.now(), threadId);
    if (inserted.changes > 0 && send) this.senders.set(this.key(agentId, ref), send);
    await this.attempt(agentId, ref, threadId);
  }

  /** Tries every pending delivery whose parent can take it now; a later retry is scheduled while any is left. */
  flush(): Promise<void> {
    this.flushing ??= this.flushPending().finally(() => (this.flushing = undefined));
    return this.flushing;
  }

  /** A deleted agent says nothing more. */
  async forget(agentId: string): Promise<void> {
    await this.db.prepare('DELETE FROM agent_deliveries WHERE agent_id = ?').run(agentId);
    for (const key of this.senders.keys()) if (key.startsWith(`${agentId}/`)) this.senders.delete(key);
  }

  private async flushPending(): Promise<void> {
    // A parent whose deletion a restart interrupted waits for that deletion to be finished or refused.
    const rows = await this.db
      .prepare(
        `SELECT d.agent_id, d.ref, d.thread_id FROM agent_deliveries d JOIN threads t ON t.id = d.thread_id
         WHERE d.settled_at IS NULL AND t.deleting IS NULL AND t.session_path IS NOT NULL
         ORDER BY d.created_at, d.rowid`,
      )
      .all<Pick<Row, 'agent_id' | 'ref' | 'thread_id'>>();
    for (const row of rows) {
      if (!this.running) break;
      await this.attempt(row.agent_id, row.ref, row.thread_id, false);
    }
    await this.reschedule();
  }

  private async attempt(agentId: string, ref: string, threadId: string, reschedule = true): Promise<void> {
    try {
      await this.ports.gate(threadId, () => this.handOver(agentId, ref));
    } catch (error) {
      this.failed(agentId, ref, error);
    }
    if (reschedule) await this.reschedule();
  }

  /** Runs behind the gate, perhaps much later: rereads the row, so a delivery settled or dropped meanwhile is not sent. */
  private async handOver(agentId: string, ref: string): Promise<void> {
    const key = this.key(agentId, ref);
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    try {
      const row = await this.db
        .prepare('SELECT * FROM agent_deliveries WHERE agent_id = ? AND ref = ? AND settled_at IS NULL')
        .get<Row>(agentId, ref);
      if (!row) return;
      const delivery = toDelivery(row);
      if (await this.ports.current(delivery)) {
        const status = await (this.senders.get(key) ?? this.ports.send)(delivery.threadId, delivery.message);
        if (status === 'queued') return;
      }
      await this.db
        .prepare('UPDATE agent_deliveries SET settled_at = ? WHERE agent_id = ? AND ref = ?')
        .run(Date.now(), agentId, ref);
      this.senders.delete(key);
    } catch (error) {
      // A kept delivery runs after its caller returned: its failure is reported and retried here, not by the gate.
      this.failed(agentId, ref, error);
      void this.reschedule();
    } finally {
      this.inflight.delete(key);
    }
  }

  private failed(agentId: string, ref: string, error: unknown): void {
    this.logger.warn(
      `Delivering ${agentId}/${ref} failed, kept for a retry: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  /** Retries later, further apart while it keeps failing, as long as anything is pending. */
  private async reschedule(): Promise<void> {
    if (!this.running) return;
    const pending = await this.db
      .prepare('SELECT 1 AS one FROM agent_deliveries WHERE settled_at IS NULL LIMIT 1')
      .get<{ one: number }>()
      .catch(() => undefined);
    if (!pending) {
      this.delay = RETRY_FIRST_MS;
      return;
    }
    if (this.timer || !this.running) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch((error: unknown) =>
        this.logger.warn(`Retrying agent deliveries failed: ${String(error)}`),
      );
    }, this.delay);
    this.timer.unref?.();
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
  }

  private key(agentId: string, ref: string): string {
    return `${agentId}/${ref}`;
  }
}
