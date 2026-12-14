import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PendingDialog, PiSessionEntry, PiUiEvent } from '@pi-kit/pi-adapter';
import type { ComposerRegistration } from '@pi-kit/protocol';
import { onTestFinished, vi } from 'vitest';
import { DatabaseService } from '../../db/database.service';
import { EventLogRepository } from '../../db/event-log.repository';
import { ThreadsRepository } from '../../db/threads.repository';
import type { PiSessionService } from '../../pi/pi-session.service';
import type { RunSnapshotsService } from '../../snapshots/run-snapshots.service';
import { EngineRegistry, PiKitEngine } from '../engines/engine-registry';
import { PiAgentRunner } from '../pi-agent-runner';

const entries: PiSessionEntry[] = [
  { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: 'one' } },
  {
    type: 'message',
    id: 'a1',
    parentId: 'u1',
    message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
  },
  { type: 'message', id: 'u2', parentId: 'a1', message: { role: 'user', content: 'two' } },
  {
    type: 'message',
    id: 'a2',
    parentId: 'u2',
    message: { role: 'assistant', content: [{ type: 'text', text: 'ok two' }] },
  },
  { type: 'message', id: 'u2b', parentId: 'a1', message: { role: 'user', content: 'two, edited' } },
];

/** A stand-in for the open pi session: its branch is the path to `leaf`, its tree is all of `entries`. */
export class FakeSessions {
  leaf: string | null = 'a1';
  streaming = false;
  async abort() {
    return undefined;
  }
  dialogs: PendingDialog[] = [];
  has() {
    return true;
  }
  isStreaming() {
    return this.streaming;
  }
  readSession = vi.fn(async (_path: string) => ({ entries: this.branch().entries }));
  private listener: ((threadId: string) => void | Promise<void>) | undefined;
  onTreeChanged(listener: (threadId: string) => void | Promise<void>): () => void {
    this.listener = listener;
    return () => undefined;
  }
  onTurnStarted(_listener: (threadId: string) => void): () => void {
    return () => undefined;
  }
  private unattached: ((threadId: string, event: PiUiEvent) => void) | undefined;
  onUnattachedUiEvent(listener: (threadId: string, event: PiUiEvent) => void): () => void {
    this.unattached = listener;
    return () => undefined;
  }
  register(registration: ComposerRegistration): void {
    this.unattached?.('t1', { kind: 'composer', registration });
  }
  async moveTo(leaf: string): Promise<void> {
    this.leaf = leaf;
    await this.listener?.('t1');
  }
  branch() {
    const byId = new Map(entries.map((e) => [e.id, e]));
    const path: PiSessionEntry[] = [];
    for (let e = this.leaf ? byId.get(this.leaf) : undefined; e; e = e.parentId ? byId.get(e.parentId) : undefined)
      path.unshift(e);
    return { entries: path, path: undefined };
  }
  leafId() {
    return this.leaf;
  }
  openTree() {
    return { entries, leafId: this.leaf };
  }
  pendingDialogs() {
    return this.dialogs;
  }
  mcpAppLookup() {
    return undefined;
  }
}

/** Use a real log for one test. Unsubscribe producers before closing SQLite. */
export async function setupRunner<
  T extends Pick<FakeSessions, 'onTreeChanged' | 'onUnattachedUiEvent' | 'onTurnStarted'>,
>(sessions: T, options: { missingFile?: boolean; snapshot?: Promise<void> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pk-runner-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const database = await DatabaseService.create({ dataDir: dir });
  onTestFinished(() => database.onApplicationShutdown());
  const log = new EventLogRepository(database);
  const threads = new ThreadsRepository(database);
  const sessionFile = join(dir, 'session.jsonl');
  if (!options.missingFile) writeFileSync(sessionFile, '{}\n');
  await threads.insertDraft({ id: 't1', sessionPath: sessionFile, cwd: dir });
  const pi = sessions as unknown as PiSessionService;
  const engines = new EngineRegistry([new PiKitEngine(pi)]);
  const { snapshot } = options;
  const snapshots: Pick<RunSnapshotsService, 'whenStarted'> | undefined = snapshot
    ? { whenStarted: () => snapshot }
    : undefined;
  const runner = new PiAgentRunner(log, threads, pi, engines, snapshots as RunSnapshotsService | undefined);
  onTestFinished(() => runner.onModuleDestroy());
  await runner.onModuleInit();
  return { database, dir, log, threads, sessionFile, sessions, runner };
}
