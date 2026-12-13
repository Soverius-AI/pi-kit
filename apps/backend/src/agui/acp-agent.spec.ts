import '../app/telemetry-off';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { verifyEvents } from '@ag-ui/client';
import { type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { isInterrupt, isTerminal } from '@pi-kit/pi-adapter';
import { firstValueFrom, from, toArray } from 'rxjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DatabaseService } from '../db/database.service';
import { EventLogRepository } from '../db/event-log.repository';
import { MetaRepository } from '../db/meta.repository';
import { ThreadsRepository } from '../db/threads.repository';
import { cloneSession, createSession, forkSession, readSession, readTree, trashSession } from '../pi/session-files';
import { SessionIndex } from '../pi/session-index';
import { removalFiles } from '../threads/session-removal';
import { sessionProof } from '../pi/session-identity';
import { BgAgentsModule } from '../bg-agents/bg-agents.module';
import { BgAgentsRepository } from '../bg-agents/bg-agents.repository';
import { BgAgentsService } from '../bg-agents/bg-agents.service';
import { RunPolicyScope } from '../pi/run-policy';
import * as loader from '../pi/load-pi';
import * as models from '../pi/model-runtime';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { ThreadsService } from '../threads/threads.service';
import { ThreadStatusService } from '../threads/thread-status.service';
import { AcpProvidersController } from './acp-providers.controller';
import { AcpSessions } from './acp-agent';
import { FreehandSessions } from './freehand-agent';
import { LocalAgent } from './local-agent';
import { createEngineRegistry } from './engine-registry';
import { permissionChoices } from './acp-session';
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
const trust = { resolveForOpen: async () => true, allowsExternalAgent: vi.fn(async () => true) };
let protection: ThreadProtectionTesting;
const config = { defaultCwd: '/unused' };
const wire = () =>
  readFileSync(join(cwd, 'wire.log'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
function start() {
  acp = new AcpSessions(rows, threads, pi as never, trust as never, status, config as never);
  const freehand = new FreehandSessions(rows, threads, pi as never, trust as never, status, {
    ...config,
    dataDir: dir,
  } as never);
  const engines = createEngineRegistry(status, pi as never, freehand, acp);
  runner = new PiAgentRunner(log, rows, pi as never, engines, { whenStarted: snapshot } as never, threads);
  return runner.onModuleInit();
}
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('PI_KIT_AGY_PATH', process.execPath);
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'pk-acp-')));
  vi.stubEnv('PI_CODING_AGENT_DIR', join(dir, 'agent'));
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', join(dir, 'sessions'));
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
  vi.restoreAllMocks();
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

const createFreehand = () => threads.create(cwd, undefined, undefined, undefined, { harness: { kind: 'freehand' } });
const freehandSessions = () => readdirSync(dir).filter((name) => name.startsWith('freehand-'));
async function scriptedModel(selected?: string[], steps?: { name: string; arguments: Record<string, unknown> }[][]) {
  const model = { provider: 'offline', id: 'test', api: 'fake', contextWindow: 128000 };
  const contexts: unknown[] = [];
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
  const mock = {
    getAuth: vi.fn(),
    checkAuth: vi.fn(),
    getAvailableSnapshot: () => [
      model,
      { ...model, provider: 'custom' },
      { ...model, provider: 'router', api: 'pi-virtual' },
    ],
    async *streamSimple(model: { provider: string; id: string; api: string }, context: unknown) {
      selected?.push(model.provider);
      contexts.push(context);
      const batch = steps?.shift();
      const call = steps ? !!batch : contexts.length === 1;
      const reason = call ? 'toolUse' : 'stop';
      const content = batch
        ? batch.map((part, index) => ({ type: 'toolCall', id: 'step-' + contexts.length + '-' + index, ...part }))
        : call
          ? [
              {
                type: 'toolCall',
                id: 'one',
                name: 'bash',
                arguments: { command: 'printf test-ok', description: 'Read the fixture' },
              },
            ]
          : [{ type: 'text', text: 'done' }];
      yield {
        type: 'done',
        reason,
        message: {
          role: 'assistant',
          content,
          model: model.id,
          api: model.api,
          provider: model.provider,
          usage: {
            input: 8,
            cacheRead: 2,
            cacheWrite: 1,
            output: 4,
            totalTokens: 15,
            cost: { input: 0.01, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.02 },
          },
          timestamp: Date.now(),
          stopReason: reason,
        },
      };
    },
  };
  if (steps) {
    vi.spyOn(loader, 'loadPiMcp').mockResolvedValue(await import('@earendil-works/pi-mcp'));
    const sdk = await loader.loadPi();
    const runtime = await sdk.ModelRuntime.create({
      authPath: join(dir, 'agent', 'auth.json'),
      modelsPath: null,
      modelsStorePath: join(dir, 'store.json'),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    runtime.registerProvider('offline', {
      apiKey: 'dummy',
      api: 'openai-completions',
      baseUrl: 'http://127.0.0.1:1/v1',
      models: [
        {
          id: 'test',
          name: 'test',
          reasoning: false,
          input: ['text', 'image'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128000,
          maxTokens: 512,
        },
      ],
    });
    Object.assign(runtime, { streamSimple: mock.streamSimple });
    vi.spyOn(models, 'createModelRuntime').mockResolvedValue(runtime);
  } else vi.spyOn(models, 'createModelRuntime').mockResolvedValue(mock as never);
  return contexts;
}

it('keeps one conversation across ACP, Freehand, Pi and back, without duplicating prompts or forwarding tool output', async () => {
  const contexts = await scriptedModel();
  const id = threadId;
  const external = { kind: 'acp', agentId: 'antigravity' } as const;
  const freehand = { kind: 'freehand' } as const;
  const native = { kind: 'pi' } as const;
  const model = { forwardedProps: { harnessOptions: { model: 'offline/test' } } };
  const users = async () =>
    messages(await replay())
      .filter((m) => m.role === 'user')
      .map((m) => m.content);
  expect((await run('alpha')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(await threads.patch(id, { harness: freehand })).toMatchObject({ id, harness: freehand });
  expect((await run('beta', model)).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  expect(contexts[0]).toMatchObject({
    messages: [
      { role: 'user', content: 'alpha' },
      { role: 'assistant', content: [{ type: 'text', text: 'answer alpha' }] },
      { role: 'user', content: 'beta' },
    ],
  });
  expect(await users()).toEqual(['alpha', 'beta']);
  await threads.patch(id, { harness: external });
  expect((await run('invalid', { forwardedProps: { harnessOptions: { invalid: 'bad' } } })).at(-1)?.type).toBe(
    EventType.RUN_ERROR,
  );
  expect((await rows.get(id))?.acpSessionId).toBeNull();
  expect((await run('gamma')).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  const prompt = wire()
    .filter((m) => m.method === 'session/prompt')
    .at(-1).params.prompt[0].text;
  expect(prompt).toContain('answer alpha');
  expect(prompt).toContain('beta');
  expect(prompt).toContain('done');
  expect(prompt).not.toContain('test-ok');
  await run('delta');
  expect(
    wire()
      .filter((m) => m.method === 'session/prompt')
      .at(-1).params.prompt[0].text,
  ).toBe('delta');
  const nativeThread = await threads.patch(id, { harness: native });
  expect(nativeThread.id).toBe(id);
  expect((await readSession(nativeThread.sessionPath!)).id).toBe(id);
  expect(await users()).toEqual(['alpha', 'beta', 'gamma', 'delta']);
  await threads.patch(id, { harness: freehand });
  expect((await run('epsilon', model)).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  expect(JSON.stringify(contexts.at(-1))).toContain('answer delta');
  expect(JSON.stringify(contexts.at(-1))).not.toContain('test-ok');
  const back = await threads.patch(id, { harness: native });
  expect(back.sessionPath).toBe(nativeThread.sessionPath);
  expect(await users()).toEqual(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
  await threads.patch(id, { harness: external });
  await threads.remove(id);
  expect(freehandSessions()).toEqual([]);
  await expect(readSession(nativeThread.sessionPath!)).rejects.toThrow();
}, 20000);

it('rejects engine changes on relayed requests, active runs, pending approvals and unknown adapters', async () => {
  const change = () => threads.patch(threadId, { harness: { kind: 'freehand' } });
  await expect(RunPolicyScope.relayed.run(true, change)).rejects.toThrow(/local host/);
  await expect(threads.patch(threadId, { harness: { kind: 'acp', agentId: 'unknown' } })).rejects.toThrow(/Unknown/);
  await log.beginRun(threadId, 'active');
  await expect(change()).rejects.toThrow(/current run/);
  await log.endRun('active', 'finished');
  expect(isInterrupt((await run('ask')).at(-1)!)).toBe(true);
  await expect(change()).rejects.toThrow(/approval/);
  expect((await rows.get(threadId))?.harness.kind).toBe('acp');
});

it('routes Freehand through the local runner, resumes its bound model, and replays after checkpoint loss', async () => {
  const contexts = await scriptedModel();
  const detail = await createFreehand();
  expect(detail).toMatchObject({ sessionPath: null, harness: { kind: 'freehand' } });
  threadId = detail.id;
  const first = await run('check', { forwardedProps: { harnessOptions: { model: 'offline/test' } } });
  expect(first.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  expect(hydrateThread(first).view.statuses['Freehand']).toBe('Freehand · ↑ 22 · ↓ 8 · $0.04');
  expect(first).toContainEqual(
    expect.objectContaining({ type: EventType.TOOL_CALL_RESULT, content: expect.stringContaining('test-ok') }),
  );
  expect((await threads.open(threadId)).freehandModel).toBe('offline/test');
  await runner.onModuleDestroy();
  await start();
  expect((await run('continue')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(JSON.stringify(contexts[2])).toContain('test-ok');
  expect((await run('switch', { forwardedProps: { harnessOptions: { model: 'other/test' } } })).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/switch models/),
  });
  expect(freehandSessions()).toHaveLength(1);
  rmSync(join(dir, freehandSessions()[0], 'state.json'));
  expect((await run('lost')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/checkpoint/),
  });
  expect(contexts).toHaveLength(3);
  const history = messages(await replay());
  expect(history.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['check', 'continue']);
  expect(pi.open).not.toHaveBeenCalled();
  await threads.remove(threadId);
  expect(freehandSessions()).toEqual([]);
});

it('blocks non-local, untrusted, restricted or unconfigured Freehand runs before accepting input', async () => {
  await expect(RunPolicyScope.relayed.run(true, createFreehand)).rejects.toThrow(/local host/);
  threadId = (await createFreehand()).id;
  await expect(RunPolicyScope.relayed.run(true, () => run('remote'))).rejects.toThrow(/local host/);
  trust.allowsExternalAgent.mockResolvedValueOnce(false);
  expect((await run('untrusted')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/Trust/),
  });
  pi.admitRun.mockResolvedValueOnce({} as never);
  expect((await run('restricted')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/policy/),
  });
  expect((await run('no model')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/Select a model/),
  });
  expect(freehandSessions()).toEqual([]);
  expect(messages(await replay())).toEqual([]);
});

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
  expect(dialog.options).toEqual(['Allow once', 'Deny once']);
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

it('distinguishes scope, native details and duplicate permission names without changing agent IDs', () => {
  const choices = permissionChoices([
    { kind: 'allow_once', name: 'Allow once', optionId: '1' },
    { kind: 'reject_once', name: 'Reject once', optionId: '2' },
    { kind: 'allow_always', name: 'Always', optionId: '3' },
    { kind: 'reject_always', name: 'Reject always', optionId: '4' },
    { kind: 'allow_once', name: 'Run tests', optionId: '5' },
    { kind: 'allow_once', name: 'Run tests', optionId: '6' },
  ]);
  expect([...choices]).toEqual([
    ['Allow once', '1'],
    ['Deny once', '2'],
    ['Always allow', '3'],
    ['Always deny', '4'],
    ['Allow once · Run tests', '5'],
    ['Allow once · Run tests #2', '6'],
  ]);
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
it('stops only the matching suspended ACP prompt and removes its approval from replay', async () => {
  await run('ask');
  const runId = (await log.lastRun(threadId))!.runId;
  expect(acp.state(threadId).suspendedRunId).toBe(runId);
  expect(await runner.stop({ threadId, runId: randomUUID() } as never)).toBe(false);
  expect(acp.state(threadId).dialogs).toHaveLength(1);
  expect(await runner.stop({ threadId, runId } as never)).toBe(true);
  await vi.waitFor(() =>
    expect(wire()).toContainEqual(expect.objectContaining({ id: 900, result: { outcome: { outcome: 'cancelled' } } })),
  );
  expect(acp.state(threadId).dialogs).toHaveLength(0);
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
  await expect(threads.prepareLocalRun(threadId, 'acp')).rejects.toThrow(/original agent folder/);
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
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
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
  ['mistral-vibe', 'PI_KIT_VIBE_ACP_PATH', 'Mistral Vibe'],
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

async function expectPrompts(...expected: string[]) {
  const dispatched = wire()
    .filter(({ method }) => method === 'session/prompt')
    .map(({ params }) => params.prompt[0].text);
  const history = messages(await replay())
    .filter((message) => message.role === 'user')
    .map((message) => message.content);
  expect(dispatched).toEqual(expected);
  expect(history).toEqual(expected);
}

it('keeps a prompt denied by folder trust out of the stream and subsequent snapshots', async () => {
  await run('one');
  trust.allowsExternalAgent.mockResolvedValueOnce(false);
  const denied = await run('two');
  expect(denied[0].type).toBe(EventType.RUN_STARTED);
  expect(denied.at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect(JSON.stringify(denied)).not.toContain('two');
  await run('three');
  await expectPrompts('one', 'three');
});

it('rejects a second local prompt before it can replace an outstanding approval', async () => {
  await run('ask');
  const dialog = (await threads.open(threadId)).state.dialog!;
  const first = await log.lastRun(threadId);
  await expect(run('second')).rejects.toThrow(/pending approval/);
  expect(await log.lastRun(threadId)).toEqual(first);
  expect((await threads.open(threadId)).state.dialog).toEqual(dialog);
  await run('', { resume: [{ interruptId: dialog.id, status: 'resolved', payload: { value: dialog.options![0] } }] });
  await expectPrompts('ask');
});

it.each(['ask', 'block'])('waits for the agent to cancel %s before allowing an immediate retry', async (text) => {
  writeFileSync(join(cwd, 'slow-cancel'), '');
  const turn = run(text);
  if (text === 'ask') await turn;
  else await vi.waitFor(() => expect(wire().some(({ method }) => method === 'session/prompt')).toBe(true));
  const stopping = runner.stop({ threadId } as never);
  if (text === 'ask') {
    await vi.waitFor(() => expect(acp.state(threadId).running).toBe(true));
    expect(await runner.isRunning({ threadId } as never)).toBe(true);
  }
  expect(await stopping).toBe(true);
  expect(acp.state(threadId).running).toBe(false);
  expect((await run('after-stop')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  await turn;
  await expectPrompts(text, 'after-stop');
  expect(wire().filter(({ method }) => method === 'initialize')).toHaveLength(1);
});

it('closes an unresponsive agent after the cancellation timeout and reopens its session on retry', async () => {
  writeFileSync(join(cwd, 'ignore-cancel'), '');
  const turn = run('block');
  await vi.waitFor(() => expect(wire().some(({ method }) => method === 'session/prompt')).toBe(true));
  expect(await runner.stop({ threadId } as never)).toBe(true);
  expect((await turn).at(-1)).toMatchObject({ result: { aborted: true } });
  expect((await run('retry')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(wire().filter(({ method }) => method === 'session/load')).toHaveLength(1);
  await expectPrompts('block', 'retry');
});

it.each(['resume', 'load'])(
  'stopping session/%s allows another attempt to restore the original session',
  async (method) => {
    await run('one');
    const original = (await rows.get(threadId))?.acpSessionId;
    await runner.onModuleDestroy();
    if (method === 'resume') writeFileSync(join(cwd, 'resume'), '');
    const pause = join(cwd, 'pause-restore');
    writeFileSync(pause, '');
    await start();
    const running = run('two');
    await vi.waitFor(() => expect(wire().some((e) => e.method === 'session/' + method)).toBe(true));
    expect(await runner.stop({ threadId } as never)).toBe(true);
    expect((await running).at(-1)).toMatchObject({ result: { aborted: true } });
    expect((await threads.open(threadId)).historyOnly).toBe(false);
    rmSync(pause);
    expect((await run('three')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(
      wire()
        .filter((e) => e.method === 'session/' + method)
        .map((e) => e.params.sessionId),
    ).toEqual([original, original]);
    await expectPrompts('one', 'three');
  },
);

function pauseSnapshot() {
  let release!: () => void;
  const gate = new Promise<undefined>((resolve) => {
    release = () => resolve(undefined);
  });
  snapshot.mockClear();
  snapshot.mockImplementationOnce(() => gate);
  return release;
}

it('does not record a prompt when the idle agent disconnects during the snapshot', async () => {
  await run('one');
  const release = pauseSnapshot();
  const running = run('two');
  await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
  acp.close();
  release();
  expect((await running).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect((await run('three')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  await expectPrompts('one', 'three');
});

it('joins a pending start during hydration without nesting runs or displaying a draft', async () => {
  await run('first');
  const release = pauseSnapshot();
  const running = run('second');
  await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
  const live: BaseEvent[] = [];
  const connection = runner.connect({ threadId, headers: { 'x-pi-kit-hydrate': '1' } }).subscribe((e) => live.push(e));
  try {
    await vi.waitFor(() => expect(live[2]).toMatchObject({ name: 'pi.thread.hydrate' }));
    expect(JSON.stringify(live)).not.toContain('second');
    release();
    await running;
    await expect(firstValueFrom(from(live.slice(1)).pipe(verifyEvents(false), toArray()))).resolves.toBeTruthy();
    expect(
      messages(live)
        .filter((m) => m.role === 'user')
        .map((m) => m.content),
    ).toEqual(['first', 'second']);
  } finally {
    release();
    connection.unsubscribe();
  }
});

it('keeps an idle non-resumable session alive when stopped during the next snapshot', async () => {
  writeFileSync(join(cwd, 'no-load'), '');
  await run('one');
  const release = pauseSnapshot();
  const running = run('two');
  await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
  try {
    expect(await runner.stop({ threadId } as never)).toBe(true);
    expect((await run('three')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  } finally {
    release();
  }
  expect((await running).at(-1)).toMatchObject({ result: { aborted: true } });
  expect((await threads.open(threadId)).historyOnly).toBe(false);
  expect(wire().filter(({ method }) => method === 'initialize')).toHaveLength(1);
  await expectPrompts('one', 'three');
});
const piHarness = { kind: 'pi' } as const;
const acpHarness = { kind: 'acp', agentId: 'antigravity' } as const;
const turnTexts = async () =>
  messages(await replay())
    .filter((m) => m.role === 'user')
    .map((m) => m.content);
async function parkedPi() {
  await scriptedModel();
  await run('before');
  await threads.patch(threadId, { harness: piHarness });
  expect(await turnTexts()).toEqual(['before']);
  await threads.patch(threadId, { harness: acpHarness });
}
it('keeps the ACP handoff pending until an accepted turn, even across a restart', async () => {
  await parkedPi();
  writeFileSync(join(cwd, 'reject-next-prompt'), '');
  expect((await run('declined')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect((await rows.get(threadId))?.acpSessionId).toBeNull();
  await runner.onModuleDestroy();
  await start();
  expect((await run('retry')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  const prompts = () =>
    wire()
      .filter((m) => m.method === 'session/prompt')
      .map((m) => m.params.prompt[0].text);
  expect(prompts().at(-1)).toContain('answer before');
  expect((await rows.get(threadId))?.acpSessionId).toBeTruthy();
  await run('next');
  expect(prompts().at(-1)).toBe('next');
}, 20000);
it('does not modify the parked Pi session when a binding update fails', async () => {
  await parkedPi();
  await run('after');
  expect(await turnTexts()).toEqual(['before', 'after']);
  vi.spyOn(rows, 'changeEngine').mockResolvedValueOnce(false);
  await expect(threads.patch(threadId, { harness: piHarness })).rejects.toThrow(/thread changed/i);
  expect((await rows.get(threadId))?.harness).toEqual(acpHarness);
  await threads.patch(threadId, { harness: piHarness });
  expect(await turnTexts()).toEqual(['before', 'after']);
}, 20000);
async function failImportCommit(published: () => boolean) {
  const exec = db.db.exec.bind(db.db);
  const spy = vi.spyOn(db.db, 'exec').mockImplementation(async (sql) => {
    if (sql === 'COMMIT' && published()) throw new Error('injected late COMMIT failure');
    return exec(sql);
  });
  try {
    await expect(threads.patch(threadId, { harness: piHarness })).rejects.toThrow('injected late COMMIT failure');
  } finally {
    spy.mockRestore();
  }
  await runner.onModuleDestroy();
  await start();
}

it.each([false, true])(
  'recovers a published Pi import after a failed commit and restart (additional turn = %s)',
  async (append) => {
    await parkedPi();
    await run('after');
    const parked = (await rows.get(threadId))!.parkedSessionPath!;
    const before = readFileSync(parked, 'utf8');
    await failImportCommit(() => readFileSync(parked, 'utf8') !== before);
    expect((await rows.get(threadId))?.harness).toEqual(acpHarness);
    const published = readFileSync(parked, 'utf8');
    // Two real turns may have identical content. Only the already published one is recovered.
    if (append) await run('after');
    await threads.patch(threadId, { harness: piHarness });
    expect(await turnTexts()).toEqual(append ? ['before', 'after', 'after'] : ['before', 'after']);
    const native = readFileSync(parked, 'utf8');
    expect(native.startsWith(published)).toBe(true);
    if (!append) expect(native).toBe(published);
  },
  20000,
);

it('rebuilds tool display rows from a first Pi import published before a failed commit', async () => {
  await scriptedModel();
  threadId = (await createFreehand()).id;
  await run('check', provider);
  const sessions = dirname((await createSession(cwd, threadId)).path);
  mkdirSync(sessions, { recursive: true });
  const files = () => readdirSync(sessions).filter((file) => file.endsWith('.jsonl'));
  await failImportCommit(() => files().length === 1);
  expect((await rows.engineDisplay(threadId)).size).toBe(0);
  const published = join(sessions, files()[0]);
  const before = readFileSync(published, 'utf8');
  expect((await threads.patch(threadId, { harness: piHarness })).sessionPath).toBe(published);
  expect(readFileSync(published, 'utf8')).toBe(before);
  expect(before).not.toContain('test-ok');
  expect(files()).toHaveLength(1);
  expect(await turnTexts()).toEqual(['check']);
  expect((await rows.engineDisplay(threadId)).size).toBe(1);
  expect(
    messages(await replay()).filter((m) => m.role === 'tool' && JSON.stringify(m).includes('test-ok')),
  ).toHaveLength(1);
}, 20000);

it('retains Freehand tool output in the UI across a Pi reconnect without putting it into model history', async () => {
  await scriptedModel();
  threadId = (await createFreehand()).id;
  await run('check', { forwardedProps: { harnessOptions: { model: 'offline/test' } } });
  expect(messages(await replay()).some((m) => m.role === 'tool' && JSON.stringify(m).includes('test-ok'))).toBe(true);
  await threads.patch(threadId, { harness: piHarness });
  expect(await turnTexts()).toEqual(['check']);
  expect(messages(await replay()).some((m) => m.role === 'tool')).toBe(true);
  expect(JSON.stringify(await log.read(threadId))).toContain('test-ok');
  const native = await rows.get(threadId);
  expect(readFileSync(native!.sessionPath!, 'utf8')).not.toContain('test-ok');
  expect(JSON.stringify(await threads.engineHistory(threadId))).not.toContain('test-ok');
  await threads.remove(threadId);
  expect((await rows.engineDisplay(threadId)).size).toBe(0);
}, 20000);
it('a sandbox binding refuses a local unsandboxed engine', async () => {
  await scriptedModel();
  const draft = await threads.create(cwd);
  protection.bindings.set(draft.id, {
    version: 1,
    mode: 'sandboxed',
    generation: 1,
    experimentalWindowsAccepted: false,
  });
  await expect(threads.patch(draft.id, { harness: { kind: 'freehand' } })).rejects.toThrow(/sandbox/i);
  expect((await rows.get(draft.id))?.harness.kind).toBe('pi');
}, 20000);
function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

// Hold the repository write under the same gate as a real engine switch.
async function overlap(target: typeof piHarness | { kind: 'acp'; agentId: string }) {
  const started = barrier();
  const release = barrier();
  const prepared = barrier();
  const change = rows.changeEngine.bind(rows);
  vi.spyOn(rows, 'changeEngine').mockImplementationOnce(async (...args) => {
    started.resolve();
    await release.promise;
    return change(...args);
  });
  const switchEngine = threads.patch(threadId, { harness: target });
  await started.promise;
  const validate = acp.assertRunAllowed.bind(acp);
  vi.spyOn(acp, 'assertRunAllowed').mockImplementationOnce((input) => {
    validate(input);
    prepared.resolve();
  });
  const pending = expect(run('queued during change')).rejects.toThrow(/engine changed/i);
  await prepared.promise;
  expect((await rows.get(threadId))?.harness).toEqual(acpHarness);
  release.resolve();
  await switchEngine;
  return await pending;
}
it.each([piHarness, { kind: 'acp' as const, agentId: 'codex' }])(
  'refuses to deliver an already selected ACP prompt after a concurrent switch to %j',
  async (target) => {
    await scriptedModel();
    vi.stubEnv('PI_KIT_CODEX_ACP_PATH', process.execPath);
    await overlap(target);
    expect((await rows.get(threadId))?.harness).toEqual(target);
    expect(await log.lastRun(threadId)).toBeUndefined();
  },
  15000,
);

it('binds provider-qualified models with identical IDs and reuses the original provider', async () => {
  const selected: string[] = [];
  await scriptedModel(selected);
  threadId = (await createFreehand()).id;
  expect((await run('provider', { forwardedProps: { harnessOptions: { model: 'custom/test' } } })).at(-1)?.type).toBe(
    EventType.RUN_FINISHED,
  );
  expect((await threads.open(threadId)).freehandModel).toBe('custom/test');
  await runner.onModuleDestroy();
  await start();
  expect((await run('resume')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(selected).toEqual(['custom', 'custom', 'custom']);
  threadId = (await createFreehand()).id;
  expect((await run('virtual', { forwardedProps: { harnessOptions: { model: 'router/test' } } })).at(-1)?.type).toBe(
    EventType.RUN_ERROR,
  );
  expect(selected).toHaveLength(3);
});

const extendedHarness = { kind: 'freehand', extended: true } as const;

it('waits for the model picker to finish opening Pi before switching an idle draft', async () => {
  await scriptedModel();
  threadId = (await threads.create(cwd)).id;
  const start = barrier();
  const finish = barrier();
  pi.open.mockImplementationOnce(async () => {
    start.resolve();
    await finish.promise;
    return { threadId, sessionFile: join(dir, 'assigned-by-pi.jsonl') };
  });
  const opening = threads.openSession(threadId);
  await start.promise;
  const pending = threads.patch(threadId, { harness: extendedHarness });
  await vi.waitFor(() => expect((threads as unknown as { switching: Set<string> }).switching.has(threadId)).toBe(true));
  expect((await rows.get(threadId))?.harness.kind).toBe('pi');
  finish.resolve();
  await opening;
  expect((await pending).harness).toEqual(extendedHarness);
  expect((await rows.get(threadId))?.parkedSessionPath).toBe(join(dir, 'assigned-by-pi.jsonl'));
  expect(pi.dispose).toHaveBeenCalledWith(threadId);
});
const provider = { forwardedProps: { harnessOptions: { model: 'offline/test' } } };
const piCall = (name: string, args = {}) => ({
  name: 'pi_call',
  arguments: { name, arguments_json: JSON.stringify(args) },
});
async function extendedThread() {
  const agentDir = join(dir, 'agent');
  mkdirSync(join(agentDir, 'extensions'), { recursive: true });
  mkdirSync(join(agentDir, 'skills', 'fixture'), { recursive: true });
  writeFileSync(
    join(agentDir, 'skills', 'fixture', 'SKILL.md'),
    '---\nname: fixture\ndescription: Check the fixture\n---\nExample instructions',
  );
  writeFileSync(
    join(agentDir, 'extensions', 'fixture.ts'),
    `
  export default function(pi) {
    pi.registerTool({name:'computer_mock',label:'Mock',description:'Computer fixture',exposure:'deferred',parameters:{type:'object',properties:{}},execute:async()=>({content:[{type:'text',text:'executed fixture'}],details:{}})});
    pi.registerTool({name:'hidden_mock',label:'Hidden',description:'Private',exposure:'hidden',parameters:{type:'object',properties:{}},execute:async()=>({content:[{type:'text',text:'never expose'}],details:{}})});
    pi.on('tool_call',async(event,ctx)=>{
      if(event.toolName==='bash'&&event.input.command==='printf forbidden')return {block:true,reason:'Shell blocked by fixture'};
      if(event.toolName==='computer_mock'&&!await ctx.ui.confirm('Allow fixture?', 'Test action'))return {block:true,reason:'Declined by fixture'};
    });
  }`,
  );
  threadId = (await threads.create(cwd, undefined, undefined, undefined, { harness: extendedHarness })).id;
  expect((await threads.open(threadId)).harness).toEqual(extendedHarness);
}

it.each([true, false])(
  'routes Freehand Extended approvals through Pi hooks (allow %s)',
  async (confirmed) => {
    await extendedThread();
    const providers: string[] = [];
    const contexts = await scriptedModel(providers, [
      [{ name: 'pi_search', arguments: { query: 'computer' } }, piCall('hidden_mock'), piCall('computer_mock')],
      [
        { name: 'bash', arguments: { command: 'printf forbidden', description: 'blocked' } },
        { name: 'bash', arguments: { command: 'printf test-ok', description: 'allowed' } },
      ],
    ]);
    const first = await run('check extension', provider);
    expect(first.at(-1), JSON.stringify(first.slice(-3))).toMatchObject({ type: EventType.RUN_FINISHED });
    expect(
      isInterrupt(first.at(-1)!),
      JSON.stringify(first.filter((e) => e.type === EventType.TOOL_CALL_RESULT).map((e) => e.content)),
    ).toBe(true);
    expect(isInterrupt((await replay()).at(-1)!)).toBe(true);
    const dialog = (await threads.open(threadId)).state.dialog!;
    expect(dialog.method).toBe('confirm');
    expect(JSON.stringify(first.at(-1))).toContain('Allow fixture?');
    await expect(threads.patch(threadId, { harness: piHarness })).rejects.toThrow(/approval/);
    const answer = { interruptId: dialog.id, status: 'resolved' as const, payload: { confirmed } };
    const reply = () => run('', { resume: [answer] });
    const second = confirmed ? await reply() : await RunPolicyScope.relayed.run(true, reply);
    expect(second.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
    expect(providers).toEqual(['offline', 'offline', 'offline']);
    expect(contexts[0]).toMatchObject({ systemPrompt: expect.stringContaining('<name>fixture</name>') });
    const payload = JSON.stringify(contexts.at(-1));
    expect(payload).toContain(confirmed ? 'executed fixture' : 'Declined by fixture');
    expect(payload).not.toContain(confirmed ? 'Declined by fixture' : 'executed fixture');
    expect(payload).toContain('Tool unavailable');
    expect(payload).not.toContain('never expose');
    expect(payload).toContain('Shell blocked by fixture');
    expect(payload).toContain('test-ok');
    expect((await threads.open(threadId)).waiting).toBe(false);
    expect((await threads.patch(threadId, { harness: { kind: 'freehand' } })).harness).toEqual({ kind: 'freehand' });
  },
  20000,
);

it('stops a Freehand Extended approval without granting it or accepting a late answer', async () => {
  await extendedThread();
  await scriptedModel(undefined, [[piCall('computer_mock')]]);
  const first = await run('check extension', provider);
  expect(isInterrupt(first.at(-1)!)).toBe(true);
  const dialog = (await threads.open(threadId)).state.dialog!;
  const resume = [{ interruptId: dialog.id, status: 'resolved' as const, payload: { confirmed: true } }];
  await expect(RunPolicyScope.relayed.run(true, () => run('new remote prompt'))).rejects.toThrow(/local host/);
  await expect(
    RunPolicyScope.relayed.run(true, () => run('', { resume: [{ ...resume[0], interruptId: 'other' }] })),
  ).rejects.toThrow(/invalid Freehand approval/i);
  await expect(RunPolicyScope.relayed.run(true, () => run('', { resume: [...resume, ...resume] }))).rejects.toThrow(
    /matching Freehand approval/i,
  );
  expect(isInterrupt((await replay()).at(-1)!)).toBe(true);
  expect(await runner.stop({ threadId, runId: randomUUID() } as never)).toBe(false);
  expect((await threads.open(threadId)).waiting).toBe(true);
  expect(await runner.stop({ threadId } as never)).toBe(true);
  await expect(run('', { resume })).rejects.toThrow(/pending approval/);
  expect((await threads.open(threadId)).waiting).toBe(false);
  expect(isInterrupt((await replay()).at(-1)!)).toBe(false);
}, 15000);

it.each(['acp', 'freehand'])(
  'stops %s while the interrupt is still being persisted',
  async (engine) => {
    if (engine === 'freehand') {
      await extendedThread();
      await scriptedModel(undefined, [[piCall('computer_mock')]]);
    }
    const saving = barrier();
    const release = barrier();
    const endRun = log.endRun.bind(log);
    vi.spyOn(log, 'endRun').mockImplementationOnce(async (...args) => {
      saving.resolve();
      await release.promise;
      return endRun(...args);
    });
    const stop = vi.spyOn(LocalAgent.prototype, 'stop');
    const running = engine === 'freehand' ? run('check extension', provider) : run('ask');
    await saving.promise;
    const stopping = runner.stop({ threadId } as never);
    try {
      await vi.waitFor(() => expect(stop).toHaveBeenCalled());
    } finally {
      release.resolve();
    }
    const [results, accepted] = await Promise.all([running, stopping]);
    expect(isInterrupt(results.at(-1)!)).toBe(true);
    expect(accepted).toBe(true);
    expect((await threads.open(threadId)).waiting).toBe(false);
    expect((await replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
    expect(await runner.stop({ threadId } as never)).toBe(false);
    expect((await run('next')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  },
  20000,
);

it.each([false, true])(
  'cancels a withdrawn Freehand approval and drains its tool (explicit Stop = %s)',
  async (stop) => {
    await extendedThread();
    const release = join(dir, 'finish');
    writeFileSync(
      join(dir, 'agent', 'extensions', 'expiry.ts'),
      `
    import {existsSync,writeFileSync} from 'node:fs';
    export default function(pi){
      pi.registerTool({name:'expire_and_wait',label:'Question',description:'Time out',parameters:{type:'object',properties:{}},execute:async(_id,_args,signal,_update,ctx)=>{
        const controller=new AbortController();
        const question=ctx.ui.confirm('Continue?', 'Test withdrawal', {signal:controller.signal});
        const until=Date.now()+8000;
        const wait=async path=>{
          while(!existsSync(path)&&Date.now()<until) await new Promise(resolve=>setTimeout(resolve,10));
        };
        await wait(${JSON.stringify(join(dir, 'withdraw'))});
        controller.abort();
        await question;
        writeFileSync(${JSON.stringify(join(dir, 'ready'))},'waiting');
        await wait(${JSON.stringify(release)});
        return {content:[{type:'text',text:'expired result'}],details:{}};
      }});
    }`,
    );
    const contexts = await scriptedModel(undefined, [[piCall('expire_and_wait'), piCall('computer_mock')]]);
    const first = await run('check expiry', provider);
    expect(isInterrupt(first.at(-1)!)).toBe(true);
    const dialog = (await threads.open(threadId)).state.dialog!;
    writeFileSync(join(dir, 'withdraw'), '');
    let stopping: Promise<boolean> | undefined;
    try {
      await vi.waitFor(() => expect(readdirSync(dir)).toContain('ready'), { timeout: 5000 });
      expect((await threads.open(threadId)).state.activity).toBe('running');
      expect(await runner.isRunning({ threadId } as never)).toBe(true);
      expect((await replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
      await expect(threads.patch(threadId, { harness: acpHarness })).rejects.toThrow(/finish the current run/i);
      await expect(threads.remove(threadId)).rejects.toThrow(/stop the run/i);
      await expect(run('new turn')).rejects.toThrow(/already running/i);
      await expect(
        run('', { resume: [{ interruptId: dialog.id, status: 'resolved', payload: { confirmed: true } }] }),
      ).rejects.toThrow(/approval/i);
      if (stop) {
        const cancel = vi.spyOn(FreehandSessions.prototype, 'stop');
        stopping = runner.stop({ threadId } as never);
        await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
      }
    } finally {
      writeFileSync(release, '');
    }
    if (stopping) expect(await stopping).toBe(true);
    await vi.waitFor(async () => expect((await threads.open(threadId)).state.activity).toBe('idle'), { timeout: 5000 });
    expect((await log.lastRun(threadId))?.status).toBe('aborted');
    expect((await log.runsOf(threadId)).filter((run) => run.status === 'aborted')).toHaveLength(1);
    expect((await replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
    expect(contexts).toHaveLength(1);
    expect((await run('next')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(contexts).toHaveLength(2);
    expect((await threads.patch(threadId, { harness: acpHarness })).harness).toEqual(acpHarness);
  },
  20000,
);

it('preserves long Bash diagnostics and command status in Freehand Extended', async () => {
  await extendedThread();
  const steps = [0, 7].map((code) => ({
    name: 'bash',
    arguments: {
      command: "printf '%042000d' 0; printf 'last-line-marker'; exit " + code,
      description: 'Run a long test log',
    },
  }));
  const contexts = await scriptedModel(undefined, [steps]);
  const response = await run('check diagnostics', provider);
  expect(response.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  const results = response.filter((event) => event.type === EventType.TOOL_CALL_RESULT);
  for (const [index, code] of [0, 7].entries()) {
    expect(results[index]).toMatchObject({
      content: expect.stringMatching(/output truncated.*full output:.*last-line-marker/s),
      metadata: { status: code ? 'failed' : 'completed' },
    });
    expect(results[index]).toMatchObject({ content: expect.stringContaining('[exit code ' + code + ']') });
    expect(JSON.stringify(contexts.at(-1))).toContain('[exit code ' + code + ']');
  }
}, 15000);

it.each([undefined, 'codemode'])(
  'preserves text from a stdio MCP tool with an unsupported image (exposure = %s)',
  async (exposure) => {
    await extendedThread();
    const server = join(dir, 'server.mjs');
    writeFileSync(
      server,
      `
    import {createInterface} from 'node:readline';
    createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)return;
      const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'demo',version:'1.0.0'}}:
      method==='tools/list'?{tools:[{name:'hello',description:'Greeting fixture',inputSchema:{type:'object',properties:{}}}]}:
      method==='tools/call'&&params.name==='hello'?{content:[{type:'text',text:'hello from stdio'},{type:'image',mimeType:'image/svg+xml',data:'PHN2Zy8+'}]}:{};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });
  `,
    );
    writeFileSync(
      join(dir, 'agent', 'mcp.json'),
      JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: [server], exposure } } }),
    );
    const contexts = await scriptedModel(undefined, [
      [{ name: 'pi_search', arguments: { query: 'mcp__demo' } }],
      [piCall('mcp__demo__hello')],
    ]);
    const response = await run('check mcp', provider);
    const results = response.filter((event) => event.type === EventType.TOOL_CALL_RESULT);
    expect(response.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
    expect(results[0]).toMatchObject({ content: expect.stringContaining('Greeting fixture') });
    expect(results[1]).toMatchObject({
      content: expect.stringMatching(/hello from stdio.*images omitted/s),
      metadata: { status: 'completed' },
    });
    expect(JSON.stringify(contexts.at(-1))).toContain('hello from stdio');
    expect(JSON.stringify(contexts.at(-1))).not.toContain('image/svg+xml');
  },
  15000,
);

it('loads the Computer Use extension in Freehand Extended with a simulated driver and returns a screenshot to the model', async () => {
  await extendedThread();
  const agentDir = join(dir, 'agent');
  const source = new URL('../../../../packages/pi-computer-use/', import.meta.url);
  // Load the shipped extension and its approval policy. Only the native OS driver is simulated.
  const extension = readFileSync(new URL('extensions/computer-use.ts', source), 'utf8');
  expect(extension).toContain("import('@trycua/cua-driver')");
  mkdirSync(join(agentDir, 'lib'));
  writeFileSync(join(agentDir, 'lib', 'computer-use.mjs'), readFileSync(new URL('lib/computer-use.mjs', source)));
  writeFileSync(
    join(agentDir, 'extensions', 'computer-use.ts'),
    extension.replace("import('@trycua/cua-driver')", "import('../lib/driver.mjs')"),
  );
  writeFileSync(join(agentDir, 'computer-use.json'), JSON.stringify({ enabled: true }));
  writeFileSync(
    join(agentDir, 'lib', 'driver.mjs'),
    `
    export const currentMacOsPermissionStatus=()=>({accessibility:true,screenRecording:true});
    export const CuaDriver={create:()=>({
      listToolsJson:async()=>JSON.stringify([{name:'click'},{name:'get_window_state',annotations:{readOnlyHint:true}}]),
      callTool:async name=>({text:'simulated '+name,images:name==='click'?[]:[{mimeType:'image/png',dataBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='}],isError:false}),
      shutdown:async()=>{}
    })};
  `,
  );
  const contexts = await scriptedModel(undefined, [[piCall('computer_get_window_state'), piCall('computer_click')]]);
  const first = await run('check computer tools', provider);
  expect(JSON.stringify(first.at(-1))).toContain('Allow pi to use this computer');
  const dialog = (await threads.open(threadId)).state.dialog!;
  await run('', { resume: [{ interruptId: dialog.id, status: 'resolved', payload: { confirmed: false } }] });
  const payload = JSON.stringify(contexts.at(-1));
  expect(payload).toContain('simulated get_window_state');
  expect(payload).toContain('"type":"image"');
  expect(payload).toContain('did not allow computer use');
  expect(payload).not.toContain('simulated click');
}, 20000);

async function importedConversation() {
  await scriptedModel();
  threadId = (await createFreehand()).id;
  await run('check', provider);
  const target = await threads.patch(threadId, { harness: piHarness });
  expect((await rows.engineDisplay(threadId)).size).toBe(1);
  return target.sessionPath!;
}

function scanDisk(path: string) {
  const index = new SessionIndex(() => dirname(dirname(path)));
  vi.spyOn(pi, 'scanSessions').mockImplementation(() => index.scan() as never);
}

it.each(['fork', 'clone'] as const)(
  'keeps imported tool cards after %s and deletion of the original',
  async (method) => {
    scanDisk(await importedConversation());
    const old = threadId;
    const child = await threads[method](old);
    threadId = child.id;
    await threads.remove(old);
    const tools = messages(await replay()).filter((m) => m.role === 'tool' && JSON.stringify(m).includes('test-ok'));
    expect(tools).toHaveLength(1);
    expect(await turnTexts()).toEqual(['check']);
    expect(readFileSync(child.sessionPath!, 'utf8')).not.toContain('test-ok');
  },
  20000,
);

async function failedFirstImport() {
  await scriptedModel();
  threadId = (await createFreehand()).id;
  await run('check', provider);
  const sessions = dirname((await createSession(cwd, threadId)).path);
  mkdirSync(sessions, { recursive: true });
  const files = () => readdirSync(sessions).filter((f) => f.endsWith('.jsonl'));
  await failImportCommit(() => files().length === 1);
  const path = join(sessions, files()[0]);
  expect(await rows.pendingImport(threadId)).toMatchObject({ path });
  scanDisk(path);
  return path;
}

it('does not reindex a deleted conversation after the first Pi import failed to commit', async () => {
  const path = await failedFirstImport();
  await threads.reconcile();
  expect((await rows.get(threadId))?.harness.kind).toBe('freehand');
  await threads.remove(threadId);
  expect(readdirSync(dirname(path)).filter((f) => f.endsWith('.jsonl'))).toEqual([]);
  expect(await rows.pendingImport(threadId)).toBeUndefined();
  await threads.reconcile();
  expect(await rows.get(threadId)).toBeUndefined();
}, 20000);

it('ignores a scan of an uncommitted import that finishes after deletion', async () => {
  const path = await failedFirstImport();
  const snapshot = await new SessionIndex(() => dirname(dirname(path))).scan();
  expect(snapshot.changed.map((file) => file.id)).toContain(threadId);
  const started = barrier(),
    release = barrier();
  vi.mocked(pi.scanSessions).mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return snapshot as never;
  });
  const reconciliation = threads.reconcile();
  await started.promise;
  try {
    await threads.remove(threadId);
  } finally {
    release.resolve();
    await reconciliation;
  }
  expect(await rows.get(threadId)).toBeUndefined();
}, 20000);

it('still owns the published prefix if a retry with new turns fails before rename', async () => {
  const path = await failedFirstImport();
  const before = readFileSync(path, 'utf8');
  await run('one more', provider);
  vi.spyOn(rows, 'changeEngine').mockResolvedValueOnce(false);
  await expect(threads.patch(threadId, { harness: piHarness })).rejects.toThrow(/thread changed/i);
  expect(readFileSync(path, 'utf8')).toBe(before);
  await threads.remove(threadId);
  expect(readdirSync(dirname(path)).filter((f) => f.endsWith('.jsonl'))).toEqual([]);
}, 20000);

it('leaves externally changed imports intact on both retry and deletion', async () => {
  const path = await failedFirstImport();
  const before = readFileSync(path, 'utf8');
  const changed = before + '\n';
  writeFileSync(path, changed);
  await expect(threads.patch(threadId, { harness: piHarness })).rejects.toThrow('edited');
  await expect(threads.remove(threadId)).rejects.toThrow('edited');
  expect(readFileSync(path, 'utf8')).toBe(changed);
  expect((await rows.get(threadId))?.harness.kind).toBe('freehand');
  writeFileSync(path, before);
  await threads.patch(threadId, { harness: piHarness });
  expect(await rows.pendingImport(threadId)).toBeUndefined();
}, 20000);

async function backgroundFixture() {
  await importedConversation();
  const children = new BgAgentsRepository(db);
  const id = randomUUID();
  await children.insert(
    {
      id,
      threadId,
      name: 'offline',
      role: 'review',
      model: null,
      permission: 'read-only',
      brief: 'review',
      submissionId: null,
      status: 'active',
      createdAt: Date.now(),
    },
    0,
  );
  const noop = vi.fn();
  const agents = new BgAgentsService(
    { dataDir: dir },
    db,
    children,
    {} as never,
    { useActions: noop, forget: noop } as never,
    protection.service(),
  );
  const module = new BgAgentsModule(
    agents,
    {} as never,
    { setAgents: noop } as never,
    threads,
    { setAgentQuestions: noop, pushAgents: noop, touch: noop } as never,
    { useBackground: noop } as never,
    {} as never,
    {} as never,
  );
  module.onModuleInit();
  return { children, id, agents };
}

it('retains the Pi session for active, blocked and starting agents', async () => {
  const { children, id } = await backgroundFixture();
  const change = () => threads.patch(threadId, { harness: acpHarness });
  await expect(change()).rejects.toThrow(/background agents/);
  await children.update(id, 0, { status: 'blocked' });
  await expect(change()).rejects.toThrow(/background agents/);
  await children.update(id, 0, { status: 'done' });
  const started = barrier(),
    finish = barrier();
  const admission = threads.withAgentAdmission(threadId, async () => {
    started.resolve();
    await finish.promise;
  });
  await started.promise;
  try {
    await expect(change()).rejects.toThrow(/background agents/);
    await expect(threads.remove(threadId)).rejects.toThrow(/background agent/);
  } finally {
    finish.resolve();
    await admission;
  }
  expect((await change()).harness).toEqual(acpHarness);
  await expect(threads.withAgentAdmission(threadId, async () => undefined)).rejects.toThrow(/require Pi/);
}, 20000);

it('waits for child cleanup before deleting its parent and refuses new work in the meantime', async () => {
  const { children, id, agents } = await backgroundFixture();
  const finish = barrier(),
    started = barrier();
  const original = agents.stopThread.bind(agents);
  vi.spyOn(agents, 'stopThread').mockImplementation(async (t) => {
    started.resolve();
    await finish.promise;
    await original(t);
  });
  const completed = vi.fn();
  const deleting = threads.remove(threadId).then(completed);
  await started.promise;
  try {
    expect(await children.unfinished()).toEqual([]);
    expect(await children.get(id)).toBeDefined();
    expect((await rows.get(threadId))?.deleting).toBe('delete');
    await expect(log.beginRun(threadId, randomUUID())).rejects.toThrow(/being deleted/);
    await expect(threads.withAgentAdmission(threadId, async () => undefined)).rejects.toThrow(/being deleted/);
    expect(completed).not.toHaveBeenCalled();
  } finally {
    finish.resolve();
    await deleting;
  }
  expect(await children.get(id)).toBeUndefined();
  expect(await rows.get(threadId)).toBeUndefined();
}, 20000);

it('retains the parent and its session if a background agent cannot be stopped', async () => {
  const { children, id, agents } = await backgroundFixture();
  const file = (await rows.get(threadId))!.sessionPath!;
  vi.spyOn(agents, 'stopThread').mockRejectedValueOnce(new Error('abort failed'));
  await expect(threads.remove(threadId)).rejects.toThrow('abort failed');
  expect((await rows.get(threadId))?.deleting).toBeUndefined();
  expect((await children.unfinished()).map((row) => row.id)).toEqual([id]);
  expect(readFileSync(file, 'utf8')).toContain('check');
  await threads.remove(threadId);
  expect(await children.get(id)).toBeUndefined();
}, 20000);

it('finishes interrupted parent and child deletion before startup reconciliation', async () => {
  const { children, id } = await backgroundFixture();
  const row = (await rows.get(threadId))!;
  expect(await rows.beginDeletion(row, 'delete', removalFiles(row.id, [row.sessionPath!]))).toBe(true);
  await expect(threads.prepareRun(threadId, cwd)).rejects.toThrow('being deleted');
  await threads.onApplicationBootstrap();
  try {
    await threads.reconcile();
  } finally {
    threads.onModuleDestroy();
  }
  expect(await children.get(id)).toBeUndefined();
  expect(await rows.get(threadId)).toBeUndefined();
}, 20000);

it('refreshes statuses and removes other missing sessions even when one child cannot stop', async () => {
  const { children, id } = await backgroundFixture();
  await children.update(id, 0, { submissionId: '42' });
  const path = (await rows.get(threadId))!.sessionPath!;
  scanDisk(path);
  const child = await threads.fork(threadId);
  renameSync(path, join(dir, 'a-held'));
  renameSync(child.sessionPath!, join(dir, 'b-held'));
  const pushes = vi.spyOn(status, 'touchAll');
  const sweep = vi.spyOn(threads['worktrees'], 'sweep');
  await threads.reconcile();
  expect(await rows.get(threadId)).toBeDefined();
  expect(await rows.get(child.id)).toBeUndefined();
  await threads.reconcile();
  expect(pushes).toHaveBeenCalledTimes(2);
  expect(sweep).toHaveBeenCalledTimes(2);
  await children.update(id, 0, { status: 'stopped' });
  await threads.reconcile();
  expect(await rows.get(threadId)).toBeUndefined();
}, 20000);

it('keeps a pending import when its project folder is offline, even if the session root is readable', async () => {
  await scriptedModel();
  threadId = (await createFreehand()).id;
  await run('check', provider);
  vi.spyOn(rows, 'changeEngine').mockResolvedValueOnce(false);
  const change = () => threads.patch(threadId, { harness: piHarness });
  await expect(change()).rejects.toThrow(/thread changed/i);
  const pending = (await rows.pendingImport(threadId))!;
  const folder = dirname(pending.path);
  expect(readdirSync(folder)).toEqual([]);
  const detached = join(dir, 'detached');
  renameSync(folder, detached);
  await expect(change()).rejects.toThrow(/reconnect/i);
  await expect(threads.remove(threadId)).rejects.toThrow(/reconnect/i);
  expect(await rows.pendingImport(threadId)).toEqual(pending);
  renameSync(detached, folder);
  await expect(change()).resolves.toMatchObject({ harness: piHarness });
}, 20000);

it.each(['active', 'parked'])(
  'retains the %s Pi conversation when the session volume is offline',
  async (state) => {
    const path = await importedConversation();
    scanDisk(path);
    await threads.reconcile();
    if (state === 'parked') await threads.patch(threadId, { harness: acpHarness });
    const root = dirname(dirname(path)),
      detached = join(dir, 'detached');
    expect(root).toBe(join(dir, 'agent', 'sessions'));
    renameSync(root, detached);
    if (state === 'parked') await expect(threads.patch(threadId, { harness: piHarness })).rejects.toThrow(/reconnect/i);
    await expect(threads.remove(threadId)).rejects.toThrow(/reconnect/i);
    renameSync(detached, root);
    scanDisk(path);
    await threads.reconcile();
    expect(await rows.get(threadId)).toMatchObject({ origin: 'app' });
    expect((await rows.engineDisplay(threadId)).size).toBe(1);
    await threads.remove(threadId);
    expect(existsSync(path)).toBe(false);
    expect(await rows.get(threadId)).toBeUndefined();
  },
  20000,
);

it('allows deleting a Pi draft before the SDK has created its folder', async () => {
  await rows.insertDraft({ id: 'empty', cwd, sessionPath: join(dir, 'absent', 'empty.jsonl') });
  await threads.remove('empty');
  expect(await rows.get('empty')).toBeUndefined();
}, 20000);

it('retains the original row, pin and tool cards when a missing file returns while stopping children', async () => {
  const path = await importedConversation();
  scanDisk(path);
  await threads.reconcile();
  await rows.update(threadId, { pinned: true });
  const held = join(dir, 'held');
  renameSync(path, held);
  threads.onDeleting(async (id) => {
    if (id === threadId) renameSync(held, path);
  });
  await threads.reconcile();
  await threads.reconcile();
  expect(await rows.get(threadId)).toMatchObject({ origin: 'app', pinned: true });
  expect((await rows.engineDisplay(threadId)).size).toBe(1);
}, 20000);

it('recovers Freehand memory cleanup after interruption immediately after the parent commit', async () => {
  await scriptedModel();
  threadId = (await createFreehand()).id;
  await run('check', provider);
  const original = rows.delete.bind(rows);
  vi.spyOn(rows, 'delete').mockImplementationOnce(async (id) => {
    await original(id);
    throw new Error('injected stop after commit');
  });
  await expect(threads.remove(threadId)).rejects.toThrow('injected stop after commit');
  expect(await rows.get(threadId)).toBeUndefined();
  expect(await rows.pendingCleanups()).toEqual([{ id: threadId, kind: 'freehand' }]);
  expect(freehandSessions()).toHaveLength(1);
  await expect(rows.insertDraft({ id: threadId, cwd, sessionPath: join(dir, 'new.jsonl') })).rejects.toThrow(
    /cleanup/i,
  );
  await expect(log.beginRun(threadId, 'reuse')).rejects.toThrow(/delet|cleanup/i);
  await threads.onApplicationBootstrap();
  try {
    await threads.reconcile();
  } finally {
    threads.onModuleDestroy();
  }
  expect(freehandSessions()).toEqual([]);
  expect(await rows.pendingCleanups()).toEqual([]);
}, 20000);

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'retries Freehand cleanup after permissions are restored',
  async () => {
    await scriptedModel();
    threadId = (await createFreehand()).id;
    await run('check', provider);
    const memory = join(dir, freehandSessions()[0]);
    const mode = statSync(memory).mode;
    chmodSync(memory, 0o500);
    try {
      await expect(threads.remove(threadId)).resolves.toBeUndefined();
      expect(await rows.get(threadId)).toBeUndefined();
      await expect(threads.prepareRun(threadId, cwd)).rejects.toThrow(/being deleted/i);
      await threads.reconcile();
      expect(await rows.pendingCleanups()).toEqual([{ id: threadId, kind: 'freehand' }]);
    } finally {
      chmodSync(memory, mode);
    }
    await threads.reconcile();
    expect(freehandSessions()).toEqual([]);
    expect(await rows.pendingCleanups()).toEqual([]);
  },
  20000,
);

it('deletes the verified first import left behind by a pre-journal build', async () => {
  const path = await failedFirstImport();
  await db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(threadId);
  await threads.remove(threadId);
  await threads.reconcile();
  expect(existsSync(path)).toBe(false);
  expect(await rows.get(threadId)).toBeUndefined();
}, 20000);

it('admits a child report racing a deletion claim refused by SQLite', async () => {
  await importedConversation();
  const started = barrier(),
    finish = barrier();
  const original = rows.beginDeletion.bind(rows);
  vi.spyOn(rows, 'beginDeletion').mockImplementationOnce(async (row, reason) => {
    started.resolve();
    await finish.promise;
    return original(row, reason);
  });
  const deletion = expect(threads.remove(threadId)).rejects.toThrow(/run started/i);
  await started.promise;
  await log.beginRun(threadId, 'raced');
  const report = threads.withAgentAdmission(threadId, async () => 'delivered');
  finish.resolve();
  await deletion;
  await expect(report).resolves.toBe('delivered');
}, 20000);

it('refuses to delete an unverified file at the pre-journal import path', async () => {
  const path = await failedFirstImport();
  await db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(threadId);
  const edited = readFileSync(path, 'utf8').replace('pi-kit.engine-import', 'unrelated-marker');
  writeFileSync(path, edited);
  await expect(threads.remove(threadId)).rejects.toThrow(/cannot be verified/i);
  expect(readFileSync(path, 'utf8')).toBe(edited);
  expect(await rows.get(threadId)).toBeDefined();
}, 20000);

it('keeps an edited session even if its old import marker and messages still match', async () => {
  const path = await failedFirstImport();
  await db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(threadId);
  const piModule = await loader.loadPi();
  piModule.SessionManager.open(path).appendSessionInfo('Edited from the command line');
  await expect(threads.remove(threadId)).rejects.toThrow(path);
  expect(readFileSync(path, 'utf8')).toContain('Edited from the command line');
  expect(await rows.get(threadId)).toBeDefined();
}, 20000);

it('retries the deletion claim when the session volume reconnects after startup', async () => {
  const path = await importedConversation();
  scanDisk(path);
  expect(await rows.beginDeletion((await rows.get(threadId))!, 'delete', removalFiles(threadId, [path]))).toBe(true);
  const folder = dirname(path),
    detached = join(dir, 'detached');
  renameSync(folder, detached);
  await threads.onApplicationBootstrap();
  try {
    await threads.reconcile();
    expect((await rows.get(threadId))?.deleting).toBe('delete');
    renameSync(detached, folder);
    await threads.reconcile();
    await threads.reconcile();
    expect(await rows.get(threadId)).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    expect(await rows.pendingCleanups()).toEqual([]);
  } finally {
    threads.onModuleDestroy();
  }
}, 20000);

it.each(['append', 'replacement'] as const)(
  'preserves a %s made while a deletion was waiting for storage',
  async (edit) => {
    const path = await importedConversation();
    scanDisk(path);
    const row = (await rows.get(threadId))!;
    await rows.beginDeletion(row, 'delete', removalFiles(threadId, [path]));
    const folder = dirname(path),
      detached = join(dir, 'detached');
    renameSync(folder, detached);
    await threads.reconcile();
    expect((await rows.get(threadId))?.deleting).toBe('delete');
    renameSync(detached, folder);
    if (edit === 'replacement') {
      const other = await pi.forkSession(path, cwd);
      renameSync(other.path, path);
    }
    const cli = (await loader.loadPi()).SessionManager.open(path);
    cli.appendMessage({ role: 'user', content: 'More recent work', timestamp: Date.now() });
    const newer = readFileSync(path);
    const independent = await pi.forkSession(path, cwd);
    await threads.reconcile();
    await threads.reconcile();
    expect(readFileSync(path)).toEqual(newer);
    expect((await rows.get(threadId))?.deleting).toBeUndefined();
    expect(await rows.get(independent.id)).toMatchObject({ origin: 'cli' });
    if (edit === 'replacement') await expect(threads.remove(threadId)).rejects.toMatchObject({ status: 409 });
  },
  20000,
);

it('deletes a verified older import even when the thread has a parked, unwritten draft', async () => {
  await scriptedModel();
  threadId = (await threads.create(cwd)).id;
  await threads.patch(threadId, { harness: { kind: 'freehand' } });
  const parked = (await rows.get(threadId))!.parkedSessionPath!;
  expect(existsSync(parked)).toBe(false);
  await run('check', provider);
  const folder = dirname(parked);
  mkdirSync(folder, { recursive: true });
  const files = () => readdirSync(folder).filter((f) => f.endsWith('.jsonl'));
  await failImportCommit(() => files().length === 1);
  const path = join(folder, files()[0]);
  expect((await rows.pendingImport(threadId))?.path).toBe(path);
  await db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(threadId);
  await threads.remove(threadId);
  scanDisk(path);
  await threads.reconcile();
  expect(existsSync(path)).toBe(false);
  expect(await rows.get(threadId)).toBeUndefined();
}, 20000);

it.each([false, true])(
  'verifies a rediscovered pre-journal import before removal (edited = %s)',
  async (edited) => {
    const path = await failedFirstImport();
    await db.db.prepare('DELETE FROM pending_pi_imports WHERE thread_id=?').run(threadId);
    const folder = dirname(path),
      detached = join(dir, 'detached');
    renameSync(folder, detached);
    await threads.remove(threadId);
    expect(await rows.get(threadId)).toBeUndefined();
    const proof = await rows.importProof(threadId, path);
    expect(proof).toBeDefined();
    expect(proof).not.toContain('check');
    expect(existsSync(folder)).toBe(false);
    renameSync(detached, folder);
    if (edited)
      (await loader.loadPi()).SessionManager.open(path).appendMessage({
        role: 'user',
        content: 'CLI edit',
        timestamp: Date.now(),
      });
    await threads.reconcile();
    await threads.reconcile();
    expect(await rows.importProof(threadId, path)).toBeUndefined();
    expect(existsSync(path)).toBe(edited);
    if (edited) expect(readFileSync(path, 'utf8')).toContain('CLI edit');
    else expect(await rows.get(threadId)).toBeUndefined();
  },
  20000,
);

it('indexes a restored file once cleanup releases the ID, even if its mtime has not changed', async () => {
  const path = await importedConversation();
  const bytes = readFileSync(path);
  scanDisk(path);
  await threads.reconcile();
  let block = true;
  threads.onDeleted(async () => {
    if (block) throw new Error('injected delayed cleanup');
  });
  await threads.remove(threadId);
  expect(await rows.get(threadId)).toBeUndefined();
  await expect(run('stale')).rejects.toMatchObject({ status: 409 });
  await expect(threads.prepareRun(threadId, cwd)).rejects.toMatchObject({ status: 409 });
  const restored = join(dirname(path), 'restored.jsonl');
  writeFileSync(restored, bytes);
  await threads.reconcile();
  expect(await rows.get(threadId)).toBeUndefined();
  block = false;
  await threads.reconcile();
  expect(await rows.pendingCleanups()).toEqual([]);
  expect(await rows.get(threadId)).toMatchObject({ origin: 'cli', sessionPath: restored });
}, 20000);

it('preserves unrelated edits at a fork destination when saving the cards fails', async () => {
  const path = await importedConversation();
  scanDisk(path);
  const old = threadId;
  const make = pi.forkSession;
  let dest = '',
    staged = '';
  vi.spyOn(pi, 'forkSession').mockImplementationOnce(async (...args) => {
    const fork = await make(...args);
    staged = fork.staged!;
    dest = fork.path;
    expect(existsSync(staged)).toBe(true);
    expect(existsSync(dest)).toBe(false);
    await threads.reconcile();
    expect(await rows.get(fork.id)).toBeUndefined();
    await expect(threads.remove(old)).rejects.toThrow(/copied/);
    await expect(threads.patch(old, { harness: acpHarness })).rejects.toThrow(/cannot change/);
    writeFileSync(dest, 'An independent user edit');
    return fork;
  });
  await db.db.exec(
    "CREATE TEMP TRIGGER fail_copy BEFORE INSERT ON thread_engine_display BEGIN SELECT RAISE(ABORT, 'card failure'); END;",
  );
  await expect(threads.fork(old)).rejects.toThrow('card failure');
  await db.db.exec('DROP TRIGGER fail_copy');
  expect(existsSync(staged)).toBe(false);
  expect(readFileSync(dest, 'utf8')).toBe('An independent user edit');
  const retry = await threads.fork(old);
  expect((await rows.engineDisplay(retry.id)).size).toBe(1);
  expect((await rows.engineDisplay(old)).size).toBe(1);
}, 20000);
it('publishes a pending copy with its cards on restart and blocks early runs', async () => {
  const path = await importedConversation();
  scanDisk(path);
  const copy = await pi.forkSession(path, cwd, { stage: true });
  await rows.claimCopy(
    { id: copy.id, sessionPath: copy.path, cwd, staged: copy.staged, proof: sessionProof(copy.staged!, copy.id) },
    await rows.engineDisplay(threadId),
  );
  await expect(threads.prepareRun(copy.id, cwd)).rejects.toMatchObject({ status: 409 });
  await expect(log.beginRun(copy.id, 'pending')).rejects.toMatchObject({
    status: 409,
    message: 'This copy is still being published.',
  });
  await expect(threads.remove(copy.id)).rejects.toMatchObject({ status: 409 });
  await threads.onApplicationBootstrap();
  try {
    await threads.reconcile();
    await threads.reconcile();
  } finally {
    threads.onModuleDestroy();
  }
  expect((await rows.engineDisplay(copy.id)).size).toBe(1);
  expect((await rows.get(copy.id))?.origin).toBe('app');
  expect(existsSync(copy.path)).toBe(true);
  expect(existsSync(copy.staged!)).toBe(false);
  expect(await rows.pendingCopies()).toEqual([]);
}, 20000);

it.each(['append', 'replacement'] as const)(
  'checks a published copy after a restart with a CLI %s',
  async (edit) => {
    const path = await importedConversation();
    scanDisk(path);
    const copy = await pi.forkSession(path, cwd, { stage: true });
    const proof = sessionProof(copy.staged!, copy.id);
    await rows.claimCopy(
      { id: copy.id, sessionPath: copy.path, cwd, staged: copy.staged, proof },
      await rows.engineDisplay(threadId),
    );
    renameSync(copy.staged!, copy.path);
    if (edit === 'replacement') {
      const other = await pi.forkSession(path, cwd);
      renameSync(other.path, copy.path);
    }
    (await loader.loadPi()).SessionManager.open(copy.path).appendMessage({
      role: 'user',
      content: 'CLI input',
      timestamp: Date.now(),
    });
    await threads.reconcile();
    if (edit === 'replacement') {
      await expect(threads.remove(copy.id)).rejects.toMatchObject({ status: 409 });
      expect(await rows.pendingCopies()).toHaveLength(1);
    } else {
      expect(await rows.pendingCopies()).toHaveLength(0);
      expect((await threads.open(copy.id)).id).toBe(copy.id);
    }
    expect(readFileSync(copy.path, 'utf8')).toContain('CLI input');
  },
  20000,
);

it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
  'allows opening and running a published fork while staging cleanup waits',
  async () => {
    const path = await importedConversation();
    scanDisk(path);
    const copy = await pi.forkSession(path, cwd, { stage: true });
    const stage = dirname(copy.staged!);
    chmodSync(stage, 0o555);
    try {
      const adopted = await threads.adopt(copy);
      await threads.reconcile();
      expect((await threads.open(adopted.id)).id).toBe(copy.id);
      expect((await threads.prepareRun(copy.id, cwd)).sessionPath).toBe(copy.path);
      expect(await rows.pendingCopies()).toMatchObject([{ id: copy.id, path: null }]);
      await threads.remove(copy.id);
      expect(existsSync(copy.path)).toBe(false);
    } finally {
      chmodSync(stage, 0o755);
    }
    await threads.reconcile();
    expect(await rows.pendingCopies()).toHaveLength(0);
    expect(existsSync(copy.staged!)).toBe(false);
  },
  20000,
);

it('discards an unpublished fork after cleanup becomes possible, without touching an independent file', async () => {
  const path = await importedConversation();
  scanDisk(path);
  const copy = await pi.forkSession(path, cwd, { stage: true });
  await rows.deferCopyDiscard(copy.id, copy.staged!);
  writeFileSync(copy.path, 'user edit');
  await threads.retryCopies();
  expect(readFileSync(copy.path, 'utf8')).toBe('user edit');
  expect(existsSync(copy.staged!)).toBe(false);
  expect(await rows.pendingCopies()).toEqual([]);
}, 20000);

it('blocks leaving Pi with an offline fork before the first replay, then hands off its complete history', async () => {
  const path = await importedConversation();
  scanDisk(path);
  const fork = await threads.fork(threadId);
  threadId = fork.id;
  const before = (await rows.get(threadId))!;
  const folder = dirname(before.sessionPath!),
    detached = join(dir, 'detached');
  expect(before.messageCount).toBeGreaterThan(0);
  expect(await log.count(threadId)).toBe(0);
  renameSync(folder, detached);
  await expect(threads.openSession(threadId)).rejects.toThrow(/reconnect/i);
  await expect(threads.prepareRun(threadId, cwd)).rejects.toThrow(/reconnect/i);
  expect((await rows.get(threadId))?.sessionPath).toBe(before.sessionPath);
  await expect(threads.patch(threadId, { harness: acpHarness })).rejects.toThrow(/reconnect/i);
  await expect(threads.remove(threadId)).rejects.toThrow(/reconnect/i);
  renameSync(detached, folder);
  await threads.patch(threadId, { harness: acpHarness });
  expect((await threads.engineHistory(threadId)).map((t) => t.text)).toContain('check');
  expect((await rows.get(threadId))?.piFileWritten).toBe(true);
  renameSync(folder, detached);
  await expect(threads.remove(threadId)).rejects.toThrow(/reconnect/i);
  renameSync(detached, folder);
  await threads.remove(threadId);
  expect(existsSync(before.sessionPath!)).toBe(false);
}, 20000);

it('keeps a clean Git worktree when removing the session is refused', async () => {
  const path = await importedConversation();
  const { execFileSync } = await import('node:child_process');
  const { WorktreeService } = await import('../worktree/worktree.service');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd, encoding: 'utf8' },
    );
  const isolated = join(dir, 'scratch');
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'Initial');
  git('worktree', 'add', '-b', 'testing', isolated);
  await rows.setWorktree(threadId, { path: isolated, branch: 'testing', projectCwd: cwd, base: 'main' });
  const worktrees = new WorktreeService(
    new MetaRepository(db),
    rows,
    pi as never,
    { kill: () => undefined } as never,
    { useWorktrees: () => undefined } as never,
    status,
    {} as never,
  );
  Object.assign(threads, { worktrees });
  const { utimesSync } = await import('node:fs');
  const { sessionMtime } = await import('../threads/session-files');
  const old = new Date(Date.now() - 20000);
  utimesSync(path, old, old);
  const original = sessionMtime(path)!;
  const file = await readSession(path);
  const selected = file.entries.find((e) => e.type === 'message')!.id;
  expect(selected).not.toBe(file.leafId);
  await rows.setLeaf(threadId, selected, original);
  await rows.setLogMtime(threadId, original);
  const events = await log.read(threadId);
  const bytes = readFileSync(path);
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    chmodSync(dirname(path), 0o555);
    try {
      await expect(threads.remove(threadId, 'remove')).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      chmodSync(dirname(path), 0o755);
    }
  }
  expect(existsSync(isolated)).toBe(true);
  expect((await rows.get(threadId))?.worktreePath).toBe(isolated);
  const unlisten = threads.onDeleting(async () => {
    git('worktree', 'lock', isolated);
  });
  try {
    await expect(threads.remove(threadId, 'remove')).rejects.toThrow(/lock/i);
  } finally {
    unlisten();
    git('worktree', 'unlock', isolated);
  }
  expect(readFileSync(path)).toEqual(bytes);
  expect(sessionMtime(path)).toBe(original);
  expect((await threads.prepareRun(threadId, cwd)).leafId).toBe(selected);
  await replay();
  expect(await log.read(threadId)).toEqual(events);
  expect((await rows.get(threadId))?.deleting).toBeUndefined();
  await threads.remove(threadId, 'remove');
  expect(existsSync(isolated)).toBe(false);
  expect(existsSync(path)).toBe(false);
}, 20000);
