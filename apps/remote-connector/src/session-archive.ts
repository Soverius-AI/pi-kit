import { ArchivePolicy, SessionArchiveSnapshot } from '@pi-kit/remote-protocol';
import { redact, redactValue } from '@pi-kit/protocol';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BackendClient } from './backend-client';
import { ArchiveThreadsSchema, BackendHydrationSchema, type ArchiveThread } from './backend-schemas';
import { ConnectorLog } from './connector-log';

const archivedRole = SessionArchiveSnapshot.shape.messages.element;

export class SessionArchive {
  static readonly intervalMs = 3500;
  static readonly policyTimeoutMs = 3000;
  static readonly catalogTimeoutMs = 4000;
  static readonly captureTimeoutMs = 5000;
  static readonly uploadTimeoutMs = 6000;
  static readonly sessionsPerPass = 4;
  static readonly budgetBytes = 768 * 1024;
  static readonly maxMessages = 2_000;
  static readonly titleLength = 200;
  private readonly recorded = new Map<string, { updatedAt: number; digest: string }>();
  private readonly log = new ConnectorLog('session archive');
  private readonly captureLog = new ConnectorLog('session capture');

  constructor(
    private readonly origin: string,
    private readonly host: string,
    private readonly key: string,
    private readonly backend: BackendClient,
  ) {}

  async watch(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.sync(signal);
        this.log.recovered();
      } catch (error) {
        if (!signal.aborted) this.log.recurring(error);
      }
      await delay(SessionArchive.intervalMs, undefined, { signal }).catch(() => undefined);
    }
  }

  private async sync(signal: AbortSignal): Promise<void> {
    const endpoint = `${this.origin}/api/remote/cloud/hosts/${this.host}/session-archive`;
    const headers = { Authorization: `Bearer ${this.key}` };
    const mode = await fetch(endpoint, {
      headers,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(SessionArchive.policyTimeoutMs)]),
    });
    if (!mode.ok) {
      await mode.body?.cancel();
      return;
    }
    const policy = ArchivePolicy.parse(await mode.json());
    if (!policy.enabled) {
      this.recorded.clear();
      return;
    }
    const threads = await this.backend.threads(
      ArchiveThreadsSchema,
      AbortSignal.any([signal, AbortSignal.timeout(SessionArchive.catalogTimeoutMs)]),
    );
    const present = new Set(threads.map(({ id }) => id));
    for (const id of this.recorded.keys()) if (!present.has(id)) this.recorded.delete(id);
    const changed = threads.filter(
      (thread) => thread.running || this.recorded.get(thread.id)?.updatedAt !== thread.updatedAt,
    );
    changed.sort((a, b) => Number(b.running) - Number(a.running) || b.updatedAt - a.updatedAt);
    for (const thread of changed.slice(0, SessionArchive.sessionsPerPass)) {
      if (signal.aborted) break;
      try {
        const messages = await this.capture(
          thread.id,
          AbortSignal.any([signal, AbortSignal.timeout(SessionArchive.captureTimeoutMs)]),
        );
        if (!messages?.length) continue;
        const snapshot = this.snapshot(thread, messages);
        const body = JSON.stringify(snapshot);
        const digest = createHash('sha256').update(body).digest('hex');
        if (this.recorded.get(thread.id)?.digest === digest) continue;
        const saved = await fetch(endpoint, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body,
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(SessionArchive.uploadTimeoutMs)]),
        });
        await saved.body?.cancel();
        if (saved.ok) this.recorded.set(thread.id, { updatedAt: thread.updatedAt, digest });
      } catch (error) {
        if (signal.aborted) break;
        this.captureLog.recurring(error);
      }
    }
  }

  private async capture(threadId: string, signal: AbortSignal): Promise<unknown[] | undefined> {
    let messages: unknown[] | undefined;
    await this.backend.connect(threadId, signal, (event) => {
      if (event.name !== 'pi.thread.hydrate') return event.type === 'RUN_ERROR';
      messages = BackendHydrationSchema.parse(event.value).messages;
      return true;
    });
    return messages;
  }

  private snapshot(thread: ArchiveThread, messages: unknown[]): SessionArchiveSnapshot {
    const kept: SessionArchiveSnapshot['messages'] = [];
    let budget = SessionArchive.budgetBytes;
    let truncated = false;
    for (const value of [...messages].reverse()) {
      const row = archivedRole.safeParse(value);
      if (!row.success) continue;
      const clean = redactValue(row.data);
      const size = Buffer.byteLength(JSON.stringify(clean)) + 1;
      if (size > SessionArchive.budgetBytes) {
        truncated = true;
        continue;
      }
      if (size > budget || kept.length === SessionArchive.maxMessages) {
        truncated = true;
        break;
      }
      kept.push(clean);
      budget -= size;
    }
    return {
      thread: thread.id,
      title: redact(thread.title || 'Untitled session').slice(0, SessionArchive.titleLength),
      updatedAt: thread.updatedAt,
      messages: kept.reverse(),
      truncated,
    };
  }
}
