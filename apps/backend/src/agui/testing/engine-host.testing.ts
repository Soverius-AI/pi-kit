import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseEvent, RunAgentInput } from '@ag-ui/core';
import { isTerminal } from '@pi-kit/pi-adapter';
import { firstValueFrom, toArray } from 'rxjs';
import { expect, onTestFinished, vi } from 'vitest';
import { DatabaseService } from '../../db/database.service';
import { ChangesRepository } from '../../db/changes.repository';
import { EventLogRepository } from '../../db/event-log.repository';
import { MetaRepository } from '../../db/meta.repository';
import { ThreadsRepository } from '../../db/threads.repository';
import { cloneSession, createSession, forkSession, readSession, readTree, trashSession } from '../../pi/session-files';
import type { PiSessionService } from '../../pi/pi-session.service';
import { ThreadProtectionTesting } from '../../pi/thread-protection.testing';
import { ThreadStatusService } from '../../threads/thread-status.service';
import { ThreadsService } from '../../threads/threads.service';
import { TreeService } from '../../tree/tree.service';
import { AcpSessions } from '../engines/acp/acp-agent';
import { createEngineRegistry } from '../engines/engine-registry';
import { PiAgentRunner } from '../pi-agent-runner';
import { hydrateThread } from '../thread-hydration';

export const piHarness = { kind: 'pi' } as const;
export const acpHarness = { kind: 'acp', agentId: 'antigravity' } as const;

export const messages = (events: BaseEvent[]) => hydrateThread(events).messages;

/** A promise a test settles by hand, to hold one side of a race open. */
export function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

/**
 * The engine host of one test: a real database, thread service and runner over the Pi and ACP engines, with
 * stand-ins for the Pi sessions, folder trust and snapshots. A spec that runs an ACP prompt mocks `node:child_process`
 * with `spawnFixtureAgent`, so the agent the host starts is the fixture.
 */
export class EngineHost {
  readonly cwd: string;
  readonly rows: ThreadsRepository;
  readonly log: EventLogRepository;
  readonly status: ThreadStatusService;
  readonly threads: ThreadsService;
  readonly protection = new ThreadProtectionTesting();
  readonly config = { defaultCwd: '/unused', dataDir: '' };
  readonly snapshot = vi.fn(async () => undefined);
  readonly trust = { resolveForOpen: async () => true, allowsExternalAgent: vi.fn(async () => true) };
  readonly pi = {
    onTreeChanged: () => () => undefined,
    onUnattachedUiEvent: () => () => undefined,
    onTurnStarted: () => () => undefined,
    has: () => false,
    isBusy: () => false,
    createSession,
    forkSession,
    cloneSession,
    treeSource: (_id: string, file: string) => readTree(file),
    modelWindow: async () => 128000,
    readSession,
    trashSession,
    composerRegistrations: () => [],
    mcpAppLookup: () => undefined,
    pendingDialogs: () => [],
    proseQuestion: () => null,
    openTree: () => undefined,
    scanSessions: async () => ({ all: [], changed: [], read: 0 }),
    dispose: vi.fn(),
    admitRun: vi.fn(async () => undefined),
    open: vi.fn(),
  };
  /** The thread that `run`, `replay` and `turnTexts` address: an ACP draft in a worktree until a test selects another. */
  threadId: string = randomUUID();
  /** The runner and the ACP sessions are replaced by `start`, as they are when the host restarts. */
  runner!: PiAgentRunner;
  acp!: AcpSessions;
  tree!: TreeService;

  constructor(
    readonly dir: string,
    readonly db: DatabaseService,
    private readonly sessions?: PiSessionService,
  ) {
    this.config.dataDir = dir;
    const pi = this.sessions ?? (this.pi as never);
    this.cwd = join(dir, 'worktree with space');
    mkdirSync(this.cwd);
    this.rows = new ThreadsRepository(db);
    this.log = new EventLogRepository(db);
    this.status = new ThreadStatusService(
      this.rows,
      this.log,
      {
        meta: async () => undefined,
        openSuggestions: async () => [],
        summaries: async () => new Map(),
        allOpenSuggestions: async () => new Map(),
      } as never,
      pi,
      { get: async () => undefined, all: async () => new Map() } as never,
      { forThread: async () => undefined, all: async () => new Map() } as never,
    );
    this.threads = new ThreadsService(
      this.rows,
      this.log,
      new MetaRepository(db),
      pi,
      this.status,
      { describe: () => undefined, sweep: async () => undefined } as never,
      {
        refreshBase: async () => undefined,
        track: async () => undefined,
        headOf: async () => null,
        estimateBases: async () => undefined,
      } as never,
      this.config as never,
      this.protection.service(),
    );
  }

  /** Construct the engines and the runner over the same database, as the host does each time it starts. */
  readonly start = () => {
    const pi = this.sessions ?? (this.pi as never);
    const trust = this.trust as never;
    this.acp = new AcpSessions(this.rows, this.threads, pi, trust, this.status, this.config as never);
    const engines = createEngineRegistry(this.status, pi, this.acp);
    this.tree = new TreeService(this.db, { moving: new Set() } as never, this.threads, pi, {} as never, engines);
    this.runner = new PiAgentRunner(
      this.log,
      this.rows,
      pi,
      engines,
      { whenStarted: this.snapshot } as never,
      this.threads,
      new ChangesRepository(this.db),
    );
    return this.runner.onModuleInit();
  };

  readonly request = (text: string, extra: Partial<RunAgentInput> = {}) => ({
    threadId: this.threadId,
    agent: {
      run: () => {
        throw new Error('opened Pi');
      },
    } as never,
    input: {
      threadId: this.threadId,
      runId: randomUUID(),
      messages: text ? [{ role: 'user', id: randomUUID(), content: text }] : [],
      tools: [],
      context: [],
      state: {},
      forwardedProps: { cwd: this.dir },
      ...extra,
    } as RunAgentInput,
  });

  readonly run = async (text: string, extra?: Partial<RunAgentInput>) => {
    const events = await firstValueFrom(this.runner.run(this.request(text, extra)).pipe(toArray()));
    expect(events.filter(isTerminal)).toHaveLength(1);
    return events;
  };

  readonly replay = () => firstValueFrom(this.runner.connect({ threadId: this.threadId } as never).pipe(toArray()));

  readonly turnTexts = async () =>
    messages(await this.replay())
      .filter((m) => m.role === 'user')
      .map((m) => m.content);

  /** What the fixture agent received over stdio. */
  readonly wire = () =>
    readFileSync(join(this.cwd, 'wire.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));

  readonly createAcp = () => this.threads.create(this.cwd, undefined, undefined, undefined, { harness: acpHarness });
}

/** A fresh host for the current test, shut down when the test finishes. */
export async function setupEngineHost(sessions?: PiSessionService): Promise<EngineHost> {
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  vi.stubEnv('PI_KIT_AGY_PATH', process.execPath);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pk-acp-')));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv('PI_CODING_AGENT_DIR', join(dir, 'agent'));
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', join(dir, 'sessions'));
  const db = await DatabaseService.create({ dataDir: dir });
  onTestFinished(() => db.onApplicationShutdown());
  const host = new EngineHost(dir, db, sessions);
  await host.rows.insertDraft({
    id: host.threadId,
    sessionPath: null,
    cwd: host.cwd,
    harness: acpHarness,
    worktree: { path: host.cwd, projectCwd: dir, branch: 'test', base: 'main' },
  });
  onTestFinished(() => host.runner?.onModuleDestroy());
  await host.start();
  return host;
}
