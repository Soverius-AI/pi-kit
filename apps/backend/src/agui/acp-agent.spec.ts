import '../app/telemetry-off';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { isInterrupt, isTerminal } from '@pi-kit/pi-adapter';
import { firstValueFrom, toArray } from 'rxjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DatabaseService } from '../db/database.service';
import { EventLogRepository } from '../db/event-log.repository';
import { MetaRepository } from '../db/meta.repository';
import { ThreadsRepository } from '../db/threads.repository';
import { RunPolicyScope } from '../pi/run-policy';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { ThreadsService } from '../threads/threads.service';
import { ThreadStatusService } from '../threads/thread-status.service';
import { AcpProvidersController } from './acp-providers.controller';
import { AcpSessions } from './acp-agent';
import { AguiService } from './agui.service';
import { PiAgentRunner } from './pi-agent-runner';
import { hydrateThread } from './thread-hydration';
import { LogCompactor } from './log-compactor';

// Substitute only the executable. Exercise the SDK, stdio, cancellation and OS process lifetime on every platform.
vi.mock('node:child_process', async (original) => {
  const child = await original<typeof import('node:child_process')>();
  return {
    ...child,
    spawn: (file: string, args: string[], options: import('node:child_process').SpawnOptions) => {
      if (file === realpathSync(process.execPath) && (args.length === 0 || args.join(' ') === 'acp')) {
        expect(options.shell).toBe(false);
        expect(options.env?.['PI_KIT_TOKEN']).toBeUndefined();
        return child.spawn(process.execPath, [join(__dirname, 'fixtures/agent.mjs'), ...args], options);
      }
      return child.spawn(file, args, options);
    },
  };
});

let dir: string, cwd: string, threadId: string;
let db: DatabaseService,
  rows: ThreadsRepository,
  log: EventLogRepository,
  runner: PiAgentRunner,
  threads: ThreadsService;
let status: ThreadStatusService, acp: AcpSessions;
const snapshot = vi.fn(async () => undefined);
const pi = {
  onTreeChanged: () => () => undefined,
  onUnattachedUiEvent: () => () => undefined,
  onTurnStarted: () => () => undefined,
  has: () => false,
  pendingDialogs: () => [],
  proseQuestion: () => null,
  openTree: () => undefined,
  scanSessions: async () => ({ all: [], changed: [], read: 0 }),
  dispose: vi.fn(),
  admitRun: vi.fn(async () => undefined),
  open: vi.fn(),
};
const trust = { allowsExternalAgent: vi.fn(async () => true) };
let protection: ThreadProtectionTesting;
const config = { defaultCwd: '/unused' };
const wire = () =>
  readFileSync(join(cwd, 'wire.log'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
function start() {
  acp = new AcpSessions(rows, threads, pi as never, trust as never, status, config as never);
  runner = new PiAgentRunner(log, rows, pi as never, { whenStarted: snapshot } as never, acp);
  return runner.onModuleInit();
}
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('PI_KIT_AGY_PATH', process.execPath);
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'pk-acp-')));
  cwd = join(dir, 'worktree with space');
  mkdirSync(cwd);
  db = await DatabaseService.create({ dataDir: dir });
  rows = new ThreadsRepository(db);
  log = new EventLogRepository(db);
  status = new ThreadStatusService(
    rows,
    log,
    {
      meta: async () => undefined,
      openSuggestions: async () => [],
      summaries: async () => new Map(),
      allOpenSuggestions: async () => new Map(),
    } as never,
    pi as never,
    { get: async () => undefined, all: async () => new Map() } as never,
    { forThread: async () => undefined, all: async () => new Map() } as never,
  );
  protection = new ThreadProtectionTesting();
  threads = new ThreadsService(
    rows,
    log,
    new MetaRepository(db),
    pi as never,
    status,
    { describe: () => undefined, sweep: async () => undefined } as never,
    {
      refreshBase: async () => undefined,
      track: async () => undefined,
      headOf: async () => null,
      estimateBases: async () => undefined,
    } as never,
    config as never,
    protection.service(),
  );
  threadId = randomUUID();
  await rows.insertDraft({
    id: threadId,
    sessionPath: null,
    cwd,
    harness: { kind: 'acp', agentId: 'antigravity' },
    worktree: { path: cwd, projectCwd: dir, branch: 'test', base: 'main' },
  });
  await start();
});
afterEach(async () => {
  await runner.onModuleDestroy();
  await db.onApplicationShutdown();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const request = (text: string, extra: Partial<RunAgentInput> = {}) => ({
  threadId,
  agent: {
    run: () => {
      throw new Error('opened Pi');
    },
  } as never,
  input: {
    threadId,
    runId: randomUUID(),
    messages: text ? [{ role: 'user', id: randomUUID(), content: text }] : [],
    tools: [],
    context: [],
    state: {},
    forwardedProps: { cwd: dir },
    ...extra,
  } as RunAgentInput,
});
async function run(text: string, extra?: Partial<RunAgentInput>) {
  const events = await firstValueFrom(runner.run(request(text, extra)).pipe(toArray()));
  expect(events.filter(isTerminal)).toHaveLength(1);
  return events;
}
const replay = () => firstValueFrom(runner.connect({ threadId } as never).pipe(toArray()));
const messages = (events: BaseEvent[]) => hydrateThread(events).messages;
it.each([
  [0, 'ok:17'],
  [1, 'deny:8'],
] as const)('resumes option %i once and keeps tool activity through replay and compaction', async (index, optionId) => {
  const first = await run('ask');
  expect(first.at(-1)).toMatchObject({ outcome: { type: 'interrupt' } });
  expect(first.map((e) => e.type)).toContain(EventType.REASONING_MESSAGE_CONTENT);
  expect(first).toContainEqual(expect.objectContaining({ activityType: 'pi.diff' }));
  expect(isInterrupt((await replay()).at(-1)!)).toBe(true);
  const detail = await threads.open(threadId);
  expect(detail.sessionPath).toBeNull();
  expect(JSON.stringify(detail)).not.toContain('server-private-id');
  expect(detail.waiting).toBe(true);
  const dialog = detail.state.dialog!;
  const answer = { interruptId: dialog.id, status: 'resolved' as const, payload: { value: dialog.options![index] } };
  expect(isInterrupt((await run('', { resume: [answer, answer] })).at(-1)!)).toBe(true);
  expect(wire().some(({ id }) => id === 900)).toBe(false);
  const second = await run('', { resume: [answer] });
  expect(second).toContainEqual(expect.objectContaining({ type: EventType.TOOL_CALL_RESULT, content: optionId }));
  expect((await run('', { resume: [answer] })).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect(wire().filter(({ id }) => id === 900)).toHaveLength(1);
  const simple = await run('again', { forwardedProps: { harnessOptions: { 'effort.native': 'high-v2' } } });
  expect(simple.some((e) => e.type === EventType.REASONING_START)).toBe(false);
  expect(wire().find(({ method }) => method === 'session/set_config_option').params.value).toBe('high-v2');
  expect(wire().find(({ method }) => method === 'session/new').params.cwd).toBe(cwd);
  expect(wire().filter(({ method }) => method === 'session/new')).toHaveLength(1);
  expect(snapshot).toHaveBeenCalledWith(threadId);
  expect(pi.admitRun).toHaveBeenCalledWith(threadId);
  expect(pi.open).not.toHaveBeenCalled();
  await new LogCompactor(log, { maxRows: 1, keepRuns: 1 }).compact(threadId);
  expect(
    messages(await replay())
      .filter((m) => m.role === 'user')
      .map((m) => m.content),
  ).toEqual(['ask', 'again']);
  expect(messages(await replay())).toContainEqual(expect.objectContaining({ role: 'reasoning', content: 'thinking' }));
  expect(messages(await replay())).toContainEqual(expect.objectContaining({ role: 'tool', content: optionId }));
});

it('keeps native model and mode IDs separate from thought level', async () => {
  await run('one');
  const harnessOptions = { model: 'provider/second', mode: 'native-review' };
  await run('two', { forwardedProps: { harnessOptions } });
  expect(wire().find(({ method }) => method === 'session/set_mode').params.modeId).toBe('native-review');
  expect(
    wire()
      .filter(({ method }) => method === 'session/set_config_option')
      .map(({ params }) => params),
  ).toEqual([expect.objectContaining({ configId: 'model', value: 'provider/second' })]);
  expect((await threads.open(threadId)).harnessOptions?.map((option) => option.current)).toEqual([
    'low',
    'provider/second',
    'native-review',
  ]);
});
it('stops a suspended prompt and removes its approval from replay', async () => {
  await run('ask');
  expect(await runner.stop({ threadId } as never)).toBe(true);
  await vi.waitFor(() =>
    expect(wire()).toContainEqual(expect.objectContaining({ id: 900, result: { outcome: { outcome: 'cancelled' } } })),
  );
  expect(acp.waiting(threadId)).toBe(false);
  expect((await replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
  expect((await log.lastRun(threadId))?.status).toBe('aborted');
  expect(messages(await replay())).toContainEqual(
    expect.objectContaining({ role: 'tool', content: expect.stringMatching(/aborted/) }),
  );
});
it('never selects a stale option carried by a cancelled answer', async () => {
  await run('ask');
  const dialog = (await threads.open(threadId)).state.dialog!;
  const events = await run('', {
    resume: [{ interruptId: dialog.id, status: 'cancelled', payload: { value: dialog.options![0] } }],
  });
  expect(wire().find(({ id }) => id === 900).result).toEqual({ outcome: { outcome: 'cancelled' } });
  expect(events.at(-1)).toMatchObject({ result: { aborted: true } });
});
it('cancels a running prompt and closes it only once', async () => {
  const result = run('block');
  await vi.waitFor(() => expect(wire().some(({ method }) => method === 'session/prompt')).toBe(true));
  expect(await runner.stop({ threadId } as never)).toBe(true);
  expect((await result).at(-1)).toMatchObject({ result: { aborted: true } });
});
it.each(['load', 'resume'])('uses session/%s after restart without duplicating history', async (method) => {
  await run('one');
  await runner.onModuleDestroy();
  if (method === 'resume') writeFileSync(join(cwd, 'resume'), '');
  await start();
  await run('two');
  const original = wire().find((item) => item.method === 'session/prompt').params.sessionId;
  expect(wire().find((item) => item.method === 'session/' + method).params.sessionId).toBe(original);
  expect(messages(await replay()).map((m) => 'content' in m && m.content)).toEqual([
    'one',
    'answer one',
    'two',
    'answer two',
  ]);
});
it('retains read-only history after death without resume support', async () => {
  await run('one');
  expect((await run('die')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  writeFileSync(join(cwd, 'no-load'), '');
  expect((await run('two')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/read-only/),
  });
  expect((await threads.open(threadId)).historyOnly).toBe(true);
  expect(messages(await replay())).toContainEqual(expect.objectContaining({ content: 'answer one' }));
  expect(wire().filter(({ method }) => method === 'session/new')).toHaveLength(1);
});
it.each([
  [0, 'ok:17'],
  [1, 'deny:8'],
] as const)('lets a paired device replay and answer option %i on an existing host session', async (index, optionId) => {
  await run('ask');
  const dialog = (await threads.open(threadId)).state.dialog!;
  const resume = [{ interruptId: dialog.id, status: 'resolved' as const, payload: { value: dialog.options![index] } }];
  expect(isInterrupt((await RunPolicyScope.relayed.run(true, replay)).at(-1)!)).toBe(true);
  const remote = () => RunPolicyScope.relayed.run(true, () => run('ignored history', { resume }));
  const result = await remote();
  expect(result).toContainEqual(expect.objectContaining({ type: EventType.TOOL_CALL_RESULT, content: optionId }));
  await expect(remote()).rejects.toThrow(/pending approval/);
  expect(wire().filter((item) => item.method === 'session/prompt')).toHaveLength(1);
  expect(wire().filter((item) => item.id === 900)).toHaveLength(1);
  expect(wire().filter((item) => item.method === 'session/new')).toHaveLength(1);
  expect((await threads.open(threadId)).waiting).toBe(false);
});

it('answers a local permission through Cloud without admitting another model turn', async () => {
  await run('ask');
  const dialog = (await threads.open(threadId)).state.dialog!;
  const cloud = (resume: RunAgentInput['resume']) =>
    RunPolicyScope.relayed.run(true, () =>
      RunPolicyScope.run({ keys: {}, localModelsDisabled: true }, () => run('ignored', { resume })),
    );
  const entry = { interruptId: dialog.id, status: 'resolved' as const, payload: { value: dialog.options![0] } };
  await expect(cloud([])).rejects.toThrow(/pending approval/);
  const result = await cloud([entry]);
  expect(result).toContainEqual(expect.objectContaining({ type: EventType.TOOL_CALL_RESULT, content: 'ok:17' }));
  await expect(cloud([entry])).rejects.toThrow(/pending approval/);
  expect(pi.admitRun).toHaveBeenCalledTimes(1);
  expect(wire().filter((item) => item.method === 'session/prompt')).toHaveLength(1);
  expect(wire().filter((item) => item.id === 900)).toHaveLength(1);
});

it('refuses stale, unknown and duplicate peer replies before opening a run and accepts cancellation', async () => {
  await run('ask');
  const first = (await log.lastRun(threadId))?.runId;
  const dialog = (await threads.open(threadId)).state.dialog!;
  const entry = { interruptId: dialog.id, status: 'resolved' as const, payload: { value: dialog.options![0] } };
  for (const resume of [
    [],
    [entry, entry],
    [{ ...entry, interruptId: 'other' }],
    [{ ...entry, payload: { value: 'not an option' } }],
  ]) {
    await expect(RunPolicyScope.relayed.run(true, () => run('ignored', { resume }))).rejects.toThrow(
      /pending approval/,
    );
  }
  expect(wire().some((item) => item.id === 900)).toBe(false);
  expect((await log.lastRun(threadId))?.runId).toBe(first);
  await RunPolicyScope.relayed.run(true, () => run('', { resume: [{ interruptId: dialog.id, status: 'cancelled' }] }));
  expect(wire().find((item) => item.id === 900).result.outcome).toEqual({ outcome: 'cancelled' });
});

it('rejects relayed prompts, governed and untrusted runs and unsupported settings', async () => {
  await expect(RunPolicyScope.relayed.run(true, () => run('remote'))).rejects.toThrow(/local host/);
  await expect(
    RunPolicyScope.relayed.run(true, () =>
      threads.create(dir, undefined, undefined, undefined, { harness: { kind: 'acp', agentId: 'antigravity' } }),
    ),
  ).rejects.toThrow(/local host/);
  await expect(RunPolicyScope.run({ keys: {} }, () => run('managed'))).rejects.toThrow(/local host/);
  trust.allowsExternalAgent.mockResolvedValueOnce(false);
  expect((await run('no')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect((await run('bad', { forwardedProps: { harnessOptions: { invented: 'value' } } })).at(-1)?.type).toBe(
    EventType.RUN_ERROR,
  );
  expect(wire().some(({ method }) => method === 'session/prompt')).toBe(false);
});
it('refuses sandboxed execution and never falls back to the project when the worktree is gone', async () => {
  protection.bindings.set(threadId, {
    version: 1,
    mode: 'sandboxed',
    generation: 1,
    experimentalWindowsAccepted: false,
  });
  expect((await run('protected')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect(pi.admitRun).not.toHaveBeenCalled();
  protection.bindings.clear();
  await rows.clearWorktree(threadId);
  await expect(threads.prepareAcpRun(threadId)).rejects.toThrow(/original agent folder/);
  expect(pi.open).not.toHaveBeenCalled();
});

it('refuses a project executable or a relative command supplied by host configuration', async () => {
  const path = join(cwd, 'agy');
  writeFileSync(path, '', { mode: 0o700 });
  for (const command of [path, './agy']) {
    vi.stubEnv('PI_KIT_AGY_PATH', command);
    expect((await run('hello')).at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      message: expect.stringMatching(/PI_KIT_AGY_PATH/),
    });
  }
  expect((await rows.get(threadId))?.acpSessionId).toBeNull();
});

it('keeps the public CopilotKit SSE and headless routes bound to the same ACP thread', async () => {
  const service = new AguiService(pi as never, threads, runner, {} as never, {} as never, config as never);
  const response = await service.handle(
    new Request('http://localhost/api/copilotkit/agent/pi/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(request('hello').input),
    }),
  );
  expect(await response.text()).toContain('answer hello');
  expect(await service.runHeadless(threadId, 'world', { cwd: dir })).toMatchObject({ status: 'finished' });
  expect(wire().filter(({ method }) => method === 'session/new')).toHaveLength(1);
});

it('reconciles Pi files independently of completed ACP history, active runs and drafts', async () => {
  await run('complete');
  for (const id of ['draft', 'gone', 'active']) {
    await rows.insertDraft({ id, cwd: dir, sessionPath: join(dir, id + '.jsonl') });
    if (id !== 'draft') await rows.recordRunEnd(id, { logMtime: 1, messageCount: 2, preview: 'pi' });
  }
  await log.beginRun('active', 'running');
  await threads.reconcile();
  expect((await rows.all()).map((row) => row.id).sort()).toEqual([threadId, 'draft', 'active'].sort());
  expect((await rows.get('draft'))?.harness).toEqual({ kind: 'pi' });
  expect((await rows.get(threadId))?.messageCount).toBe(2);
  await expect(threads.prepareRun(threadId, dir)).rejects.toThrow(/does not use Pi/);
  await expect(threads.openSession(threadId)).rejects.toThrow(/does not use Pi/);
  await expect(threads.treeSource(threadId)).rejects.toThrow(/session tree/);
  await expect(rows.bindAcpSession(threadId, 'antigravity', 'new')).rejects.toThrow(/already/);
  expect((await threads.patch(threadId, { title: 'Edited' })).title).toBe('Edited');
  await threads.remove(threadId);
  expect(await rows.get(threadId)).toBeUndefined();
  expect(await log.count(threadId)).toBe(0);
});

it('recovers a stale ACP run on startup without reading a Pi session', async () => {
  await runner.onModuleDestroy();
  const runId = randomUUID();
  await log.beginRun(threadId, runId);
  await log.append(threadId, runId, { type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
  await start();
  expect((await log.lastRun(threadId))?.status).toBe('aborted');
  expect((await replay()).filter(isTerminal)).toHaveLength(1);
  expect(pi.open).not.toHaveBeenCalled();
});
it('drains a running ACP prompt on shutdown and releases its lock', async () => {
  const result = run('block');
  await vi.waitFor(() => expect(wire().some(({ method }) => method === 'session/prompt')).toBe(true));
  await expect(run('second')).rejects.toThrow(/already running/);
  await runner.onModuleDestroy();
  expect((await result).at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: 'aborted' });
  expect(await log.staleRuns()).toEqual([]);
});

it.each([
  ['codex', 'PI_KIT_CODEX_ACP_PATH', 'Codex'],
  ['claude-code', 'PI_KIT_CLAUDE_AGENT_ACP_PATH', 'Claude Code'],
] as const)(
  'uses the bound %s adapter without arguments, even if the request names another provider',
  async (agentId, variable, name) => {
    vi.stubEnv(variable, process.execPath);
    vi.stubEnv('PI_KIT_AGY_PATH', './unavailable');
    const controller = new AcpProvidersController(config as never);
    expect(controller.list()).toContainEqual({ id: agentId, installed: true });
    expect(controller.list()).toContainEqual({ id: 'antigravity', installed: false });
    expect(() => RunPolicyScope.relayed.run(true, () => controller.list())).toThrow(/local host/);
    const target = await threads.create(cwd, undefined, undefined, undefined, { harness: { kind: 'acp', agentId } });
    threadId = target.id;
    const events = await run('ask', { forwardedProps: { agentId: 'antigravity', command: 'ignored' } });
    expect(JSON.stringify(events.at(-1))).toContain(name);
    expect(readFileSync(join(cwd, 'args.json'), 'utf8')).toBe('[]');
    expect((await threads.open(threadId)).harness).toEqual({ kind: 'acp', agentId });
    await runner.stop({ threadId } as never);
  },
);

it('refuses arbitrary commands as provider IDs', async () => {
  await expect(
    threads.create(cwd, undefined, undefined, undefined, { harness: { kind: 'acp', agentId: './untrusted' } }),
  ).rejects.toThrow(/Unknown local agent/);
});

it('keeps two threads with the same agent in the same folder independent', async () => {
  vi.stubEnv('PI_KIT_CLAUDE_AGENT_ACP_PATH', process.execPath);
  const create = () =>
    threads.create(cwd, undefined, undefined, undefined, {
      harness: { kind: 'acp', agentId: 'claude-code' },
    });
  const first = await create();
  threadId = first.id;
  await run('ask');
  const pending = (await threads.open(first.id)).state.dialog;
  expect(pending?.method).toBe('select');
  const second = await create();
  threadId = second.id;
  expect((await run('other')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect((await threads.open(first.id)).state.dialog).toEqual(pending);
  expect((await rows.get(first.id))?.acpSessionId).not.toEqual((await rows.get(second.id))?.acpSessionId);
  await runner.stop({ threadId: first.id } as never);
});
