import '../../../app/telemetry-off';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BaseEvent, EventType } from '@ag-ui/core';
import { isInterrupt, isTerminal } from '@pi-kit/pi-adapter';
import { changeCustomAcpAgent } from '@pi-kit/service-host';
import { acpProviderRegistry } from '@pi-kit/protocol';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { RunPolicyScope } from '../../../pi/run-policy';
import * as loader from '../../../pi/load-pi';
import { AcpActivityView } from './acp-activity';
import * as driver from './acp-driver';
import type { AcpCallbacks } from './acp-driver';
import { AcpSession } from './acp-session';
import { AntigravityActivity } from './antigravity-activity';
import { AcpProvidersController } from './acp-providers.controller';
import { AguiService } from '../../agui.service';
import { LogCompactor } from '../../log-compactor';
import { barrier, type EngineHost, messages, setupEngineHost } from '../../testing/engine-host.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../../testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
});

it('discovers choices before sending and uses the same unbound session for the first prompt', async () => {
  const [options] = await Promise.all([host.acp.options(host.threadId), host.acp.options(host.threadId)]);
  expect(options.map((o) => o.category)).toEqual(['thought_level', 'model', 'mode']);
  expect(host.wire().map((m) => m.method)).toEqual(['initialize', 'initialize', 'session/new']);
  expect((await host.rows.get(host.threadId))?.acpSessionId).toBeNull();
  expect(await host.log.count(host.threadId)).toBe(0);
  await host.run('first', {
    forwardedProps: { harnessOptions: { 'effort.native': 'high-v2', model: 'provider/second', mode: 'native-review' } },
  });
  expect(host.wire().map((m) => m.method)).toEqual([
    'initialize',
    'initialize',
    'session/new',
    'session/set_config_option',
    'session/set_config_option',
    'session/set_mode',
    'session/prompt',
  ]);
  expect(
    host
      .wire()
      .filter((m) => m.method === 'session/set_config_option')
      .map((m) => m.params.configId),
  ).toEqual(['model', 'effort.native']);
  expect((await host.rows.get(host.threadId))?.acpSessionId).toBeTruthy();
});

it('uses only a saved local command for custom ACP threads', async () => {
  const add = { name: 'Local example', executable: process.execPath, args: ['acp'] };
  const [agent] = changeCustomAcpAgent(host.dir, { add });
  const controller = new AcpProvidersController(host.config as never, host.acp);
  expect(controller.list().at(-1)).toEqual({ id: agent.id, installed: true });
  expect(() => changeCustomAcpAgent(host.dir, { add })).toThrow(/name/);
  expect(() => changeCustomAcpAgent(host.dir, { add: { ...add, executable: './workspace' } })).toThrow(/absolute/);
  const harness = { kind: 'acp' as const, agentId: agent.id };
  host.threadId = (await host.threads.create(host.cwd, undefined, undefined, undefined, { harness })).id;
  await host.run('hello', { forwardedProps: { command: 'ignored', args: ['ignored'] } });
  expect(JSON.parse(readFileSync(join(host.cwd, 'args.json'), 'utf8'))).toEqual(['acp']);
  changeCustomAcpAgent(host.dir, { remove: agent.id });
  expect(controller.list().some((item) => item.id === agent.id)).toBe(false);
  await expect(host.threads.create(host.cwd, undefined, undefined, undefined, { harness })).rejects.toThrow(/Unknown/);
});

it('still lists built-ins without overwriting unreadable custom agent definitions', () => {
  const file = join(host.dir, 'acp-agents.json');
  writeFileSync(file, '{');
  const controller = new AcpProvidersController(host.config as never, host.acp);
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  expect(controller.list().map((item) => item.id)).toEqual(acpProviderRegistry.list().map((item) => item.id));
  expect(warning).toHaveBeenCalled();
  expect(() => changeCustomAcpAgent(host.dir, { remove: 'custom-broken' })).toThrow(/configuration/);
  expect(readFileSync(file, 'utf8')).toBe('{');
});

it('keeps native model and mode IDs separate from thought level', async () => {
  await host.run('one');
  const harnessOptions = { model: 'provider/second', mode: 'native-review' };
  await host.run('two', { forwardedProps: { harnessOptions } });
  expect(host.wire().find(({ method }) => method === 'session/set_mode').params.modeId).toBe('native-review');
  expect(
    host
      .wire()
      .filter(({ method }) => method === 'session/set_config_option')
      .map(({ params }) => params),
  ).toEqual([expect.objectContaining({ configId: 'model', value: 'provider/second' })]);
  expect((await host.threads.open(host.threadId)).harnessOptions?.map((option) => option.current)).toEqual([
    'low',
    'provider/second',
    'native-review',
  ]);
});

it.each(['load', 'resume'])('uses session/%s after restart without duplicating history', async (method) => {
  await host.run('one');
  await host.runner.onModuleDestroy();
  if (method === 'resume') writeFileSync(join(host.cwd, 'resume'), '');
  await host.start();
  await host.run('two');
  const original = host.wire().find((item) => item.method === 'session/prompt').params.sessionId;
  const restored = host.wire().find((item) => item.method === 'session/' + method).params;
  expect(restored.sessionId).toBe(original);
  expect(restored.configOptions).toEqual(method === 'resume' ? [] : undefined);
  expect(messages(await host.replay()).map((m) => 'content' in m && m.content)).toEqual([
    'one',
    'answer one',
    'two',
    'answer two',
  ]);
});

it.each([1, 2])(
  'reads an ACP v%i outline after log collapse and restart without opening an engine',
  async (version) => {
    const id = host.threadId;
    if (version === 2) writeFileSync(join(host.cwd, 'v2'), '');
    expect(await host.tree.tree(id)).toMatchObject({ branchMode: 'portable', turns: 0 });
    expect(existsSync(join(host.cwd, 'wire.log'))).toBe(false);
    await host.run('one');
    await host.run('two');
    const users = messages(await host.replay()).filter((message) => message.role === 'user');
    const before = await host.tree.tree(id);
    expect(before.rows.filter((row) => row.kind === 'turn').map((row) => [row.id, row.preview])).toEqual(
      users.map((message) => [message.id, message.content]),
    );
    expect(before).toMatchObject({ leafRowId: users[1].id, turns: 2, branchMode: 'portable' });
    const collapsed = await new LogCompactor(host.log, { maxRows: 1, keepRuns: 1 }).compact(id);
    expect(collapsed.collapsed).toBeGreaterThan(0);
    // The old process may still write its final session/close after the restart.
    const starts = () => host.wire().filter(({ method }) => method === 'initialize').length;
    const beforeRestart = starts();
    await host.runner.onModuleDestroy();
    await host.start();
    expect(await host.tree.tree(id)).toEqual(before);
    await expect(host.tree.raw(id)).rejects.toMatchObject({ status: 409 });
    await expect(host.tree.entryText(id, users[0].id)).resolves.toMatchObject({ text: 'one' });
    await expect(host.tree.navigate(id, users[0].id)).rejects.toMatchObject({ status: 409 });
    await expect(host.tree.label(id, users[0].id, 'test')).rejects.toMatchObject({ status: 409 });
    expect(starts()).toBe(beforeRestart);
    expect(host.pi.open).not.toHaveBeenCalled();
  },
);

it('retains read-only history after death without resume support', async () => {
  await host.run('one');
  expect((await host.run('die')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  writeFileSync(join(host.cwd, 'no-load'), '');
  expect((await host.run('two')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/read-only/),
  });
  expect((await host.threads.open(host.threadId)).historyOnly).toBe(true);
  expect(await host.tree.tree(host.threadId)).toMatchObject({
    branchMode: 'portable',
    rows: expect.arrayContaining([expect.objectContaining({ preview: 'one' })]),
  });
  expect(messages(await host.replay())).toContainEqual(expect.objectContaining({ content: 'answer one' }));
  expect(host.wire().filter(({ method }) => method === 'session/new')).toHaveLength(1);
});

it('rejects relayed prompts, governed and untrusted runs and unsupported settings', async () => {
  await expect(RunPolicyScope.relayed.run(true, () => host.acp.options(host.threadId))).rejects.toThrow(/local host/);
  host.trust.allowsExternalAgent.mockResolvedValueOnce(false);
  expect(await host.acp.options(host.threadId)).toEqual([]);
  expect(existsSync(join(host.cwd, 'wire.log'))).toBe(false);
  await expect(RunPolicyScope.relayed.run(true, () => host.run('remote'))).rejects.toThrow(/local host/);
  await expect(
    RunPolicyScope.relayed.run(true, () =>
      host.threads.create(host.dir, undefined, undefined, undefined, {
        harness: { kind: 'acp', agentId: 'antigravity' },
      }),
    ),
  ).rejects.toThrow(/local host/);
  await expect(RunPolicyScope.run({ keys: {} }, () => host.run('managed'))).rejects.toThrow(/local host/);
  host.trust.allowsExternalAgent.mockResolvedValueOnce(false);
  expect((await host.run('no')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect((await host.run('bad', { forwardedProps: { harnessOptions: { invented: 'value' } } })).at(-1)?.type).toBe(
    EventType.RUN_ERROR,
  );
  expect(host.wire().some(({ method }) => method === 'session/prompt')).toBe(false);
});

it('refuses sandboxed execution and never falls back to the project when the worktree is gone', async () => {
  host.protection.bindings.set(host.threadId, {
    version: 1,
    mode: 'sandboxed',
    generation: 1,
    experimentalWindowsAccepted: false,
  });
  expect((await host.run('protected')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect(host.pi.admitRun).not.toHaveBeenCalled();
  host.protection.bindings.clear();
  await host.rows.clearWorktree(host.threadId);
  await expect(host.threads.prepareLocalRun(host.threadId, 'acp')).rejects.toThrow(/original agent folder/);
  expect(host.pi.open).not.toHaveBeenCalled();
});

it('refuses a project executable or a relative command supplied by host configuration', async () => {
  const path = join(host.cwd, 'agy');
  writeFileSync(path, '', { mode: 0o700 });
  for (const command of [path, './agy']) {
    vi.stubEnv('PI_KIT_AGY_PATH', command);
    expect((await host.run('hello')).at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      message: expect.stringMatching(/PI_KIT_AGY_PATH/),
    });
  }
  expect((await host.rows.get(host.threadId))?.acpSessionId).toBeNull();
});

it('keeps the public CopilotKit SSE and headless routes bound to the same ACP thread', async () => {
  const service = new AguiService(
    host.pi as never,
    host.threads,
    host.runner,
    {} as never,
    {} as never,
    host.config as never,
  );
  const response = await service.handle(
    new Request('http://localhost/api/copilotkit/agent/pi/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(host.request('hello').input),
    }),
  );
  expect(await response.text()).toContain('answer hello');
  expect(await service.runHeadless(host.threadId, 'world', { cwd: host.dir })).toMatchObject({ status: 'finished' });
  expect(host.wire().filter(({ method }) => method === 'session/new')).toHaveLength(1);
});

it('reconciles Pi files independently of completed ACP history, active runs and drafts', async () => {
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
  await host.run('complete');
  for (const id of ['draft', 'gone', 'active']) {
    await host.rows.insertDraft({ id, cwd: host.dir, sessionPath: join(host.dir, id + '.jsonl') });
    if (id !== 'draft') await host.rows.recordRunEnd(id, { logMtime: 1, messageCount: 2, preview: 'pi' });
  }
  await host.log.beginRun('active', 'running');
  await host.threads.reconcile();
  expect((await host.rows.all()).map((row) => row.id).sort()).toEqual([host.threadId, 'draft', 'active'].sort());
  expect((await host.rows.get('draft'))?.harness).toEqual({ kind: 'pi' });
  expect((await host.rows.get(host.threadId))?.messageCount).toBe(2);
  await expect(host.threads.prepareRun(host.threadId, host.dir)).rejects.toThrow(/does not use Pi/);
  await expect(host.threads.openSession(host.threadId)).rejects.toThrow(/does not use Pi/);
  await expect(host.threads.treeSource(host.threadId)).rejects.toThrow(/session tree/);
  await expect(host.rows.bindAcpSession(host.threadId, 'antigravity', 'new')).rejects.toThrow(/already/);
  expect((await host.threads.patch(host.threadId, { title: 'Edited' })).title).toBe('Edited');
  await host.threads.remove(host.threadId);
  expect(await host.rows.get(host.threadId)).toBeUndefined();
  expect(await host.log.count(host.threadId)).toBe(0);
});

it('recovers a stale ACP run on startup without reading a Pi session', async () => {
  await host.runner.onModuleDestroy();
  const runId = randomUUID();
  await host.log.beginRun(host.threadId, runId);
  await host.log.append(host.threadId, runId, {
    type: EventType.RUN_STARTED,
    threadId: host.threadId,
    runId,
  } as BaseEvent);
  await host.start();
  expect((await host.log.lastRun(host.threadId))?.status).toBe('aborted');
  expect((await host.replay()).filter(isTerminal)).toHaveLength(1);
  expect(host.pi.open).not.toHaveBeenCalled();
});

it('drains a running ACP prompt on shutdown and releases its lock', async () => {
  const result = host.run('block');
  await vi.waitFor(() => expect(host.wire().some(({ method }) => method === 'session/prompt')).toBe(true));
  await expect(host.run('second')).rejects.toThrow(/already running/);
  await host.runner.onModuleDestroy();
  expect((await result).at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: 'aborted' });
  expect(await host.log.staleRuns()).toEqual([]);
});

it('detects registered agents and launches only the provider bound to the thread', async () => {
  const controller = new AcpProvidersController(host.config as never, host.acp);
  const providers = acpProviderRegistry.list();
  for (const provider of providers) vi.stubEnv(provider.pathVariable, './unavailable');
  for (const enabled of providers) {
    vi.stubEnv(enabled.pathVariable, process.execPath);
    expect(controller.list()).toEqual(providers.map(({ id }) => ({ id, installed: id === enabled.id })));
    vi.stubEnv(enabled.pathVariable, './unavailable');
  }
  expect(() => RunPolicyScope.relayed.run(true, () => controller.list())).toThrow(/local host/);

  vi.stubEnv('PI_KIT_FREEHAND_ACP_PATH', process.execPath);
  const harness = { kind: 'acp', agentId: 'freehand' } as const;
  const target = await host.threads.create(host.cwd, undefined, undefined, undefined, { harness });
  host.threadId = target.id;
  const events = await host.run('ask', { forwardedProps: { agentId: 'antigravity', command: 'ignored' } });
  expect(JSON.stringify(events.at(-1))).toContain('Freehand');
  expect(JSON.parse(readFileSync(join(host.cwd, 'args.json'), 'utf8'))).toEqual(['acp']);
  expect((await host.threads.open(host.threadId)).harness).toEqual(harness);
  await host.runner.stop({ threadId: host.threadId } as never);
});

it('refuses arbitrary commands as provider IDs', async () => {
  await expect(
    host.threads.create(host.cwd, undefined, undefined, undefined, {
      harness: { kind: 'acp', agentId: './untrusted' },
    }),
  ).rejects.toThrow(/Unknown local agent/);
});

it('keeps two threads with the same agent in the same folder independent', async () => {
  vi.stubEnv('PI_KIT_CLAUDE_AGENT_ACP_PATH', process.execPath);
  const create = () =>
    host.threads.create(host.cwd, undefined, undefined, undefined, {
      harness: { kind: 'acp', agentId: 'claude-code' },
    });
  const first = await create();
  host.threadId = first.id;
  const events = await host.run('ask', { forwardedProps: { agentId: 'antigravity', command: 'ignored' } });
  expect(JSON.stringify(events.at(-1))).toContain('Claude Code');
  expect(JSON.parse(readFileSync(join(host.cwd, 'args.json'), 'utf8'))).toEqual([]);
  const pending = (await host.threads.open(first.id)).state.dialog;
  expect(pending?.method).toBe('select');
  const second = await create();
  host.threadId = second.id;
  expect((await host.run('other')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect((await host.threads.open(first.id)).state.dialog).toEqual(pending);
  expect((await host.rows.get(first.id))?.acpSessionId).not.toEqual((await host.rows.get(second.id))?.acpSessionId);
  await host.runner.stop({ threadId: first.id } as never);
});

it('releases the deletion listener when a host restarts', async () => {
  const previous = vi.spyOn(host.acp, 'release');
  await host.runner.onModuleDestroy();
  await host.start();
  const current = vi.spyOn(host.acp, 'release');
  const draft = await host.createAcp();
  await host.threads.remove(draft.id);
  expect(current).toHaveBeenCalledWith(draft.id);
  expect(previous).not.toHaveBeenCalled();
});

it('rejects Pi-only inputs before opening an ACP session', async () => {
  for (const forwardedProps of [
    { followTurn: true },
    { streamingBehavior: 'steer' },
    { streamingBehavior: 'followUp' },
    { __proxiedMCPRequest: {} },
  ]) {
    await expect(host.run('check', { forwardedProps }), JSON.stringify(forwardedProps)).rejects.toThrow(
      /steering or MCP relays/,
    );
  }
  expect(await host.log.lastRun(host.threadId)).toBeUndefined();
});

it.each(['v2', 'strict-v1'])(
  'discovers slash commands before sending and routes child requests after foreground idle (%s)',
  async (mode) => {
    writeFileSync(join(host.cwd, mode), '');
    await host.acp.options(host.threadId);
    const activity = () => host.acp.activity(host.threadId);
    expect(activity().commands).toEqual([
      { name: 'review', description: 'Review changes with subagents', hint: 'scope' },
    ]);
    expect(
      host
        .wire()
        .filter((m) => m.method === 'initialize')
        .map((m) => m.params.protocolVersion),
    ).toEqual(mode === 'v2' ? [2] : [2, 1]);
    expect(host.wire().some((m) => m.method === 'session/prompt')).toBe(false);
    const events = await host.run('/review recovery');
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(JSON.stringify(events)).not.toContain('Checking replay');
    expect(activity().commands).toHaveLength(1);
    const [first, second] = activity().tasks;
    expect(first.entries.filter((e) => e.kind === 'task')).toHaveLength(1);
    expect(second).toMatchObject({ title: 'Windows compatibility', state: 'finished' });
    expect(second.entries).toEqual([
      expect.objectContaining({ kind: 'reply', text: 'Windows paths with spaces are covered.' }),
    ]);
    expect(host.acp.state(host.threadId)).toMatchObject({ running: false, hasBackgroundWork: true });
    const request = first.permissions[0];
    const answer = { type: 'answer', request: request.id, choice: request.choices[0] } as const;
    await expect(host.acp.act(host.threadId, second.id, answer)).rejects.toThrow();
    await expect(host.acp.act(host.threadId, second.id, { type: 'cancel' })).rejects.toThrow();
    await expect(RunPolicyScope.relayed.run(true, () => host.acp.act(host.threadId, first.id, answer))).rejects.toThrow(
      /local host/,
    );
    await host.acp.act(host.threadId, first.id, answer);
    await expect(host.acp.act(host.threadId, first.id, answer)).rejects.toThrow();
    await vi.waitFor(() => expect(activity().tasks[0].entries.at(-1)?.text).toContain('Reviewing'));
    await host.acp.act(host.threadId, first.id, { type: 'cancel' });
    await vi.waitFor(() => expect(activity().tasks[0].state).toBe('cancelled'));
    expect(host.wire().find((m) => m.method === 'session/cancel').params.sessionId).toBe('a');
  },
);

it('shows confirmed Antigravity launches once without assuming child status or controls', async () => {
  await host.run('delegate');
  const tasks = () => host.acp.activity(host.threadId).tasks;
  expect(tasks()).toMatchObject([
    { title: 'Range review', state: 'launched', canCancel: false, entries: [{ kind: 'task', text: 'Read range.ts' }] },
    { title: 'Price review', state: 'launched', canCancel: false, entries: [{ kind: 'task', text: 'Read price.ts' }] },
  ]);
  expect(host.acp.state(host.threadId).hasBackgroundWork).toBe(false);
  await expect(host.acp.act(host.threadId, tasks()[0].id, { type: 'cancel' })).rejects.toThrow();
  expect(host.wire().some((m) => m.method === 'session/cancel')).toBe(false);
  await host.run('/review');
  expect(tasks().map((child) => child.title)).toEqual(['Crash recovery', 'Windows compatibility']);
});

it('links modern agy records by parent and tool ID, keeping interim messages separate from reports', async () => {
  const parent = randomUUID();
  const dir = (id: string, part: string) => join(host.dir, id, '.system_generated', part);
  const put = (id: string, part: string, file: string, value: unknown) => {
    mkdirSync(dir(id, part), { recursive: true });
    writeFileSync(join(dir(id, part), file + '.json'), JSON.stringify(value));
  };
  const time = '2026-01-01T10:00:00Z';
  const link = (call: string, source = parent, state = 'SUBAGENT_STATE_ALIVE') => {
    const id = randomUUID();
    put(parent, 'subagents', id, { conversationId: id, state });
    put(id, 'messages', randomUUID(), {
      sender: parent,
      recipient: id,
      timestamp: time,
      sourceMetadata: { tool: { conversationId: source, toolCall: { name: 'invoke_subagent', id: call } } },
    });
    return id;
  };
  const child = link('call');
  link('call', randomUUID()); // Same call ID from a different conversation.
  const report = randomUUID();
  put(parent, 'messages', report, { sender: child, recipient: parent, timestamp: time, content: 'Still working' });
  mkdirSync(dir(child, 'logs'), { recursive: true });
  const path = join(dir(child, 'logs'), 'transcript.jsonl');
  // The reader must skip a large old result and avoid pairing a missing result with a later call.
  const log =
    [
      { step_index: 0, type: 'GENERIC', status: 'DONE', content: 'x'.repeat(530000) },
      { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'omitted' }] },
      {
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'test-model',
        thinking: 'private',
        tool_calls: [{ name: 'read_file', args: { Path: '"range.ts"' } }],
      },
      { step_index: 3, type: 'GENERIC', status: 'DONE', content: 'file content' },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n';
  writeFileSync(path, log + '{"step_index":');
  const view = new AntigravityActivity(parent, vi.fn(), host.dir);
  try {
    for (const toolCallId of ['call', 'unrelated'])
      view.launch({ toolCallId, title: 'Run invoke_subagent', rawInput: { Role: 'Review', Prompt: 'Review this' } });
    await vi.waitFor(() =>
      expect(view.tasks[0]).toMatchObject({
        state: 'running',
        description: 'test-model',
        canCancel: false,
        entries: [
          { kind: 'task' },
          { kind: 'tool', text: 'omitted', status: 'unknown' },
          { kind: 'tool', text: 'read_file · range.ts', detail: 'file content' },
          { kind: 'message', text: 'Still working' },
        ],
      }),
    );
    expect(JSON.stringify(view.tasks)).not.toContain('private');
    view.finishTurn();
    await vi.waitFor(() => expect(view.tasks[0].state).toBe('unknown'));
    put(parent, 'messages', report, { sender: child, recipient: parent, timestamp: time, content: 'Finished review' });
    writeFileSync(path, log + JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', status: 'DONE' }));
    await vi.waitFor(() =>
      expect(view.tasks[0].entries.at(-1)).toMatchObject({ kind: 'reply', text: 'Finished review' }),
    );
    // A later scan should not erase a finished result when its descriptor is being rewritten.
    writeFileSync(join(dir(parent, 'subagents'), child + '.json'), '{');
    link('unrelated', parent, 'SUBAGENT_STATE_KILLED');
    await vi.waitFor(() => expect(view.tasks.map((t) => t.state)).toEqual(['finished', 'cancelled']));
  } finally {
    view.close();
  }
});

it('records each agent-initiated v2 follow-up after idle without sending another prompt', async () => {
  writeFileSync(join(host.cwd, 'v2'), '');
  await host.run('launch');
  await vi.waitFor(async () => {
    expect(messages(await host.replay()).map((m) => 'content' in m && m.content)).toEqual([
      'launch',
      'Both running',
      'First report',
      'Second report',
    ]);
  });
  const runs = (await host.log.read(host.threadId)).filter(({ event }) => isTerminal(event));
  expect(new Set(runs.map(({ runId }) => runId)).size).toBe(3);
  expect(await host.turnTexts()).toEqual(['launch']);
  expect(host.wire().filter((m) => m.method === 'session/prompt')).toHaveLength(1);
});

it.each(['commit', 'rollback'])('holds early v2 follow-ups behind branch publication (%s)', async (result) => {
  writeFileSync(join(host.cwd, 'v2'), '');
  await host.run('one');
  const start = (await host.log.read(host.threadId)).at(-1)!.seq;
  const turn = messages(await host.replay()).find((message) => message.role === 'user')!;
  const { revision } = await host.tree.tree(host.threadId);
  const saving = barrier();
  const publishPath = host.rows.publishPath.bind(host.rows);
  vi.spyOn(host.rows, 'publishPath').mockImplementationOnce((...args) =>
    saving.promise.then(() => {
      if (result === 'rollback') throw new Error('injected branch write failure');
      return publishPath(...args);
    }),
  );
  const updates = vi.spyOn(AcpActivityView.prototype, 'update');
  const branch = host.run('launch', {
    forwardedProps: { piKitBranch: { turnId: turn.id, cut: 'before', expectedRevision: revision } },
  });
  const idle = () => updates.mock.calls.filter(([, update]) => (update as { state?: unknown }).state === 'idle');
  try {
    // The fixture is idle once before it starts, then after the launch and after each report.
    await vi.waitFor(() => expect(idle()).toHaveLength(4));
  } finally {
    saving.resolve();
  }
  const events = await branch;
  if (result === 'rollback') {
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: 'EVENT_LOG_ERROR' });
    await vi.waitFor(() => expect(host.acp.state(host.threadId).running).toBeFalsy());
    expect(await host.turnTexts()).toEqual(['one']);
    expect((await host.log.read(host.threadId)).filter(({ seq }) => seq > start)).toEqual([]);
    await host.run('again');
    expect(await host.turnTexts()).toEqual(['one', 'again']);
    return;
  }
  const success = expect.objectContaining({
    type: EventType.RUN_FINISHED,
    outcome: { type: 'success' },
    result: { aborted: false },
  });
  await vi.waitFor(async () => {
    const ended = (await host.log.read(host.threadId)).filter(({ seq, event }) => seq > start && isTerminal(event));
    expect(ended.map(({ event }) => event)).toEqual([success, success, success]);
    expect(new Set(ended.map(({ runId }) => runId)).size).toBe(3);
  });
  await vi.waitFor(async () => expect(await host.runner.isRunning({ threadId: host.threadId } as never)).toBe(false));
  expect(host.acp.state(host.threadId)).toMatchObject({ running: false, dialogs: [] });
  expect(messages(await host.replay()).map((m) => 'content' in m && m.content)).toEqual([
    'launch',
    'Both running',
    'First report',
    'Second report',
  ]);
  expect(
    host
      .wire()
      .filter((m) => m.method === 'session/prompt')
      .map((m) => m.params.prompt[0].text),
  ).toEqual(['one', 'launch']);
});

const restart = async () => {
  await host.runner.onModuleDestroy();
  await host.start();
};

/** Replace the first turn, as the desktop does when it is edited. */
async function editFirst(
  text: string,
  harnessOptions?: Record<string, string>,
  harnessOptionCategories?: Record<string, string>,
) {
  const turn = messages(await host.replay()).find((message) => message.role === 'user')!;
  const { revision } = await host.tree.tree(host.threadId);
  const piKitBranch = { turnId: turn.id, cut: 'before', expectedRevision: revision };
  return host.run(text, { forwardedProps: { piKitBranch, harnessOptions, harnessOptionCategories } });
}

/** Every setting the agent was asked to change, in order. */
const applied = () =>
  host
    .wire()
    .filter(({ method }) => method === 'session/set_config_option' || method === 'session/set_mode')
    .map(({ params }) => [params.configId ?? 'mode', params.value ?? params.modeId]);

/** Matches an option list with this effort and model selected. */
const shown = (effort: string, model: string) =>
  expect.arrayContaining([
    expect.objectContaining({ category: 'thought_level', current: effort }),
    expect.objectContaining({ category: 'model', current: model }),
  ]);

it.each([
  ['another thread loads options', 'commit'],
  ['another thread loads options', 'rollback'],
  ['its own preview fails', 'commit'],
  ['its own preview fails', 'rollback'],
])('keeps an unpublished branch open when %s (%s)', async (event, result) => {
  const { threadId } = host;
  const other = await host.createAcp();
  await host.run('one');
  await restart();
  const evicts = event === 'another thread loads options';
  if (evicts) expect(await host.acp.options(threadId)).not.toEqual([]);
  const saving = barrier();
  const entered = barrier();
  const publishPath = host.rows.publishPath.bind(host.rows);
  vi.spyOn(host.rows, 'publishPath').mockImplementationOnce(async (...args) => {
    entered.resolve();
    await saving.promise;
    if (result === 'rollback') throw new Error('injected branch write failure');
    return publishPath(...args);
  });
  const branch = editFirst('edited', { model: 'provider/second' });
  const noLoad = join(host.cwd, 'no-load');
  try {
    await entered.promise;
    if (evicts) expect(await host.acp.options(other.id)).not.toEqual([]);
    else {
      writeFileSync(noLoad, '');
      await expect(host.acp.options(threadId)).rejects.toThrow(/cannot restore/);
      rmSync(noLoad);
    }
    expect(host.acp.state(threadId).running).toBe(true);
  } finally {
    saving.resolve();
  }
  const events = await branch;
  const prompts = () =>
    host
      .wire()
      .filter(({ method }) => method === 'session/prompt')
      .map(({ params }) => ({ sessionId: params.sessionId, text: params.prompt[0].text }));
  const model = (await host.rows.get(threadId))?.acpSettings?.['model'];
  if (result === 'commit') {
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(prompts().map(({ text }) => text)).toEqual(['one', 'edited']);
    expect(await host.turnTexts()).toEqual(['edited']);
    expect(model).toBe('provider/second');
    return;
  }
  expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: 'EVENT_LOG_ERROR' });
  expect(model).toBe('provider/first');
  await vi.waitFor(() => expect(host.acp.state(threadId).running).toBeFalsy());
  expect((await host.run('again')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  // The session that got the unsaved edit is gone. The thread continues in its original one.
  expect(prompts().at(-1)).toEqual({ sessionId: prompts()[0].sessionId, text: 'again' });
  expect(await host.turnTexts()).toEqual(['one', 'again']);
});

it.each([true, false])(
  'keeps the model and effort for a branch after a restart (restorable: %s)',
  async (restorable) => {
    const kept = [
      ['model', 'provider/second'],
      ['effort.native', 'high-v2'],
    ];
    const mode = ['mode', 'native-review'];
    await host.run('one', { forwardedProps: { harnessOptions: Object.fromEntries([...kept, mode]) } });
    expect(applied()).toEqual([...kept, mode]);
    await restart();
    if (!restorable) {
      writeFileSync(join(host.cwd, 'no-load'), '');
      expect((await host.run('lost')).at(-1)).toMatchObject({ message: expect.stringMatching(/read-only/) });
    }
    expect((await editFirst('edited')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
    // Permission modes are not stored, so the agent's own default applies.
    expect((await host.rows.get(host.threadId))?.acpSettings).toEqual(Object.fromEntries(kept));
    expect(applied()).toEqual([...kept, mode, ...kept]);
    await restart();
    // The composer may discover the options before the edit. The preview then shows what the edit will use.
    if (restorable) expect(await host.acp.options(host.threadId)).toEqual(shown('high-v2', 'provider/second'));
    await editFirst('edited again');
    expect(applied()).toEqual([...kept, mode, ...kept, ...kept, ...(restorable ? kept : [])]);
  },
);

it.each([
  ['a restart', false],
  ['a restart', true],
  ['selecting a saved path', false],
  ['selecting a saved path', true],
])('keeps the model and effort for an ordinary prompt after %s (preview: %s)', async (event, preview) => {
  const { threadId } = host;
  const kept = { model: 'provider/second', 'effort.native': 'high-v2' };
  await host.run('one', { forwardedProps: { harnessOptions: { ...kept, mode: 'native-review' } } });
  if (event === 'a restart') await restart();
  else {
    await editFirst('edited');
    const { rows, revision } = await host.tree.tree(threadId);
    await host.tree.navigate(threadId, rows.find((row) => row.preview === 'one')!.id, { expectedRevision: revision });
  }
  const before = applied().length;
  if (preview) {
    expect(await host.acp.options(threadId)).toEqual(shown('high-v2', 'provider/second'));
    expect((await host.threads.open(threadId)).harnessOptions).toEqual(shown('high-v2', 'provider/second'));
  }
  expect((await host.run('two')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  // Applied once, by the preview or by the send, and without the permission mode.
  expect(applied().slice(before)).toEqual(Object.entries(kept));
  expect(host.acp.state(threadId).harnessOptions).toEqual(shown('high-v2', 'provider/second'));
  expect((await host.rows.get(threadId))?.acpSettings).toEqual(kept);
});

it('keeps an explicit change when discovery restores the saved selection at the same time', async () => {
  const { threadId } = host;
  const saved = { model: 'provider/second', 'effort.native': 'high-v2' };
  await host.run('one', { forwardedProps: { harnessOptions: saved } });
  await restart();
  const [, events] = await Promise.all([
    host.acp.options(threadId),
    host.run('two', { forwardedProps: { harnessOptions: { model: 'provider/first' } } }),
  ]);
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  const before = applied().length;
  // Discovery on a session in use only reads it.
  expect(await host.acp.options(threadId)).toEqual(shown('high-v2', 'provider/first'));
  expect(applied()).toHaveLength(before);
  expect((await host.rows.get(threadId))?.acpSettings).toEqual({ ...saved, model: 'provider/first' });
});

it.each(
  ['start', 'model'].flatMap((when) =>
    ['discovery', 'prompt', 'edit', 'live edit', 'live edit v2'].map((flow) => [when, flow]),
  ),
)('never applies a saved effort to an option that became a mode (from: %s, via: %s)', async (when, flow) => {
  if (flow === 'live edit v2') writeFileSync(join(host.cwd, 'v2'), '');
  await host.run('one', {
    forwardedProps: { harnessOptions: { model: 'provider/second', 'effort.native': 'high-v2' } },
  });
  if (!flow.startsWith('live edit')) await restart();
  writeFileSync(join(host.cwd, 'effort-as-mode'), when);
  const before = applied().length;
  if (flow === 'discovery')
    expect(await host.acp.options(host.threadId)).toContainEqual(
      expect.objectContaining({ id: 'effort.native', category: 'mode', current: 'low' }),
    );
  else {
    const events = await (flow === 'prompt' ? host.run('two') : editFirst('edited'));
    // The v1 fixture also loses its live legacy mode. V2 has no legacy mode to preserve.
    if (flow === 'live edit') {
      expect(events.at(-1)).toMatchObject({
        type: EventType.RUN_ERROR,
        message: expect.stringContaining('permission mode'),
      });
      expect(await host.turnTexts()).toEqual(['one']);
    } else expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  }
  expect(applied().slice(before)).toEqual([['model', 'provider/second']]);
});

it('rejects an explicit effort that becomes a permission mode when the model changes', async () => {
  writeFileSync(join(host.cwd, 'effort-as-mode'), 'model');
  const events = await host.run('one', {
    forwardedProps: { harnessOptions: { model: 'provider/second', 'effort.native': 'high-v2' } },
  });
  expect(applied()).toEqual([['model', 'provider/second']]);
  expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' });
});

it.each<[string, Record<string, string>, boolean]>([
  ['v1', {}, true],
  ['v2', {}, true],
  ['v1', { model: 'provider/second' }, true],
  ['v1', {}, false],
  ['v2', {}, false],
])(
  'rejects an explicit effort that the new session of an edit offers as a mode (%s, with %j, category sent: %s)',
  async (variant, model, named) => {
    if (variant === 'v2') writeFileSync(join(host.cwd, 'v2'), '');
    await host.run('one');
    const current = host.acp.state(host.threadId).harnessOptions;
    expect(current).toContainEqual(
      expect.objectContaining({ id: 'effort.native', category: 'thought_level', current: 'low' }),
    );
    writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
    const before = applied().length;
    // The client sends the category the user chose from. For an older client, the session the edit started
    // from says what the option was. The new session never does.
    const seen = named ? { 'effort.native': 'thought_level' } : undefined;
    const events = await editFirst('edited', { ...model, 'effort.native': 'high-v2' }, seen);
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' });
    expect(applied().slice(before)).toEqual(Object.entries(model));
    expect(host.acp.state(host.threadId).harnessOptions).toEqual(current);
    expect(await host.turnTexts()).toEqual(['one']);
  },
);

it.each(['start', 'model'])('applies a mode chosen for an edit under its category (from: %s)', async (when) => {
  writeFileSync(join(host.cwd, 'effort-as-mode'), when);
  await host.run('one', { forwardedProps: { harnessOptions: { model: 'provider/second' } } });
  expect(host.acp.state(host.threadId).harnessOptions).toContainEqual(
    expect.objectContaining({ id: 'effort.native', category: 'mode', current: 'low' }),
  );
  const before = applied().length;
  const events = await editFirst('edited', { 'effort.native': 'high-v2' }, { 'effort.native': 'mode' });
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(applied().slice(before)).toEqual([
    ['model', 'provider/second'],
    ['effort.native', 'high-v2'],
  ]);
});

it('keeps the permission mode of a live session for its branch', async () => {
  const chosen = { model: 'provider/second', mode: 'native-review' };
  await host.run('one', { forwardedProps: { harnessOptions: chosen } });
  expect((await editFirst('edited')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(applied()).toEqual([...Object.entries(chosen), ...Object.entries(chosen)]);
});

/** Make the agent refuse one value for as long as `refusal` returns a message. */
function refuse(refused: string, refusal: () => string) {
  const connect = driver.connectAcp;
  vi.spyOn(driver, 'connectAcp').mockImplementation(async (...args) => {
    const connection = await connect(...args);
    const configure = connection.configure.bind(connection);
    connection.configure = async (id, configId, value) => {
      const message = refusal();
      if (message && value === refused) throw new Error(message);
      await configure(id, configId, value);
    };
    return connection;
  });
}

it.each(['another choice', 'a retry'])('reports a refused saved model until %s succeeds', async (recovery) => {
  const { threadId } = host;
  await host.run('one', {
    forwardedProps: { harnessOptions: { model: 'provider/second', 'effort.native': 'high-v2' } },
  });
  await restart();
  let refusal = 'Model unavailable';
  refuse('provider/second', () => refusal);
  // Without a preview, the send is the first to report the refusal. It never falls back to another model.
  const refused = { type: EventType.RUN_ERROR, message: 'Model unavailable' };
  expect((await host.run('two')).at(-1)).toMatchObject(refused);
  // The composer shows the choice the next send will ask for, why it failed and what else is available.
  expect(host.acp.state(threadId).harnessOptions).toBeUndefined();
  const options = await host.acp.options(threadId);
  expect(options).toEqual(shown('high-v2', 'provider/second'));
  expect(options.find(({ id }) => id === 'model')).toMatchObject({
    error: 'Model unavailable',
    choices: [{ id: 'provider/first' }, { id: 'provider/second' }],
  });
  // The saved effort is still pending. The agent was never asked for it, so it did not refuse it.
  expect(options.find(({ id }) => id === 'effort.native')).not.toHaveProperty('error');
  expect((await host.run('two')).at(-1)).toMatchObject(refused);
  expect((await editFirst('edited')).at(-1)).toMatchObject(refused);
  expect((await host.rows.get(threadId))?.acpSettings).toMatchObject({ model: 'provider/second' });
  if (recovery === 'a retry') {
    refusal = 'Model unavailable for Bearer ' + 'x'.repeat(32);
    const retry = await host.acp.options(threadId);
    expect(retry.find(({ id }) => id === 'model')?.error).toMatch(/^Model unavailable for \[redacted .*\]$/);
    refusal = '';
    const restored = await host.acp.options(threadId);
    expect(restored).toEqual(shown('high-v2', 'provider/second'));
    expect(restored.some((option) => 'error' in option)).toBe(false);
    expect((await host.run('three')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
    return;
  }
  const events = await host.run('three', { forwardedProps: { harnessOptions: { model: 'provider/first' } } });
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect((await host.rows.get(threadId))?.acpSettings).toMatchObject({ model: 'provider/first' });
});

it('reports a refused saved effort on the effort after its model was restored', async () => {
  const { threadId } = host;
  await host.run('one', {
    forwardedProps: { harnessOptions: { model: 'provider/second', 'effort.native': 'high-v2' } },
  });
  await restart();
  refuse('high-v2', () => 'Effort unavailable');
  const before = applied().length;
  const options = await host.acp.options(threadId);
  expect(applied().slice(before)).toEqual([['model', 'provider/second']]);
  expect(options).toEqual(shown('high-v2', 'provider/second'));
  expect(options.find(({ id }) => id === 'effort.native')).toMatchObject({ error: 'Effort unavailable' });
  expect(options.find(({ id }) => id === 'model')).not.toHaveProperty('error');
  const events = await host.run('two', { forwardedProps: { harnessOptions: { 'effort.native': 'low' } } });
  expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(host.acp.state(threadId).harnessOptions).toEqual(shown('low', 'provider/second'));
});

it('prefers an explicit change over the saved model', async () => {
  await host.run('one', { forwardedProps: { harnessOptions: { model: 'provider/second' } } });
  await restart();
  // The fixture already starts on this model, so nothing has to be applied.
  await editFirst('edited', { model: 'provider/first' });
  expect(applied()).toEqual([['model', 'provider/second']]);
  expect((await host.rows.get(host.threadId))?.acpSettings).toMatchObject({ model: 'provider/first' });
});

it('does not carry the saved model to another agent', async () => {
  vi.stubEnv('PI_KIT_CLAUDE_AGENT_ACP_PATH', process.execPath);
  await host.run('one', { forwardedProps: { harnessOptions: { model: 'provider/second' } } });
  await host.threads.patch(host.threadId, { harness: { kind: 'acp', agentId: 'claude-code' } });
  expect((await host.rows.get(host.threadId))?.acpSettings).toBeUndefined();
  expect((await editFirst('edited')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(applied()).toEqual([['model', 'provider/second']]);
});

it.each([true, false])('keeps early v2 permissions in the turn that asked (ended natively: %s)', async (ended) => {
  let native!: AcpCallbacks;
  vi.spyOn(driver, 'connectAcp').mockImplementation(async (_provider, _cwd, callbacks) => {
    native = callbacks;
    return {
      version: 2,
      options: [],
      busy: false,
      open: async () => 'native',
      configure: async () => undefined,
      prompt: async (_id, _text, inserted) => {
        await inserted();
        return 'end_turn';
      },
      cancel: async () => undefined,
      close: () => undefined,
    };
  });
  const reports: BaseEvent[][] = [];
  const session = new AcpSession(
    host.threadId,
    host.cwd,
    acpProviderRegistry.list()[0],
    vi.fn(),
    vi.fn(),
    (_runId, events) => {
      const report: BaseEvent[] = [];
      reports.push(report);
      events.subscribe((event) => report.push(event));
    },
  );
  onTestFinished(() => session.close());
  await session.open(null);
  const ask = () =>
    native.permission(
      {
        sessionId: 'native',
        title: 'Run tests?',
        options: [{ name: 'Once', kind: 'allow_once', optionId: 'ok' }],
      },
      new AbortController().signal,
    );
  const cancelled = { outcome: { outcome: 'cancelled' } };
  const working = () => new Promise<string>(() => undefined);
  const saving = barrier();
  const events: BaseEvent[] = [];
  const turn = session.prompt('run', 'go', (event) => events.push(event), () => saving.promise);
  // Everything below arrives while the host is still saving the branch.
  const first = ask();
  native.turn(ended ? Promise.resolve('end_turn') : working());
  const queued = ask();
  if (ended) native.turn(working());
  saving.resolve();
  await turn;

  // The first turn ended without an answer, so it finishes normally and never shows the question.
  expect(await first).toEqual(cancelled);
  expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, outcome: { type: 'success' } });
  await vi.waitFor(() => expect(reports).toHaveLength(ended ? 2 : 1));
  if (ended) {
    expect(await queued).toEqual(cancelled);
    expect(reports[0].at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, outcome: { type: 'success' } });
    expect(reports[1].some(isTerminal)).toBe(false);
    expect(session.dialogs).toEqual([]);
  } else {
    expect(isInterrupt(reports[0].at(-1)!)).toBe(true);
    expect(session.dialogs).toHaveLength(1);
  }
});

it('waits for v2 idle, renders patches once, resumes and never retries a rejected or failed prompt on v1', async () => {
  writeFileSync(join(host.cwd, 'v2'), '');
  const events = await host.run('hello', { forwardedProps: { harnessOptions: { model: 'provider/second' } } });
  expect(host.wire().find((m) => m.method === 'session/set_config_option').params).toMatchObject({
    type: 'id',
    configId: 'model',
  });
  const diff = messages(events).find((message) => message.role === 'activity' && message.activityType === 'pi.diff');
  const tool = messages(events).find((message) => message.role === 'tool');
  expect(diff?.id).toBe('diff:' + (tool?.role === 'tool' ? tool.toolCallId : undefined));
  expect(messages(events)).toContainEqual(expect.objectContaining({ content: 'answer hello' }));
  await host.runner.onModuleDestroy();
  await host.start();
  expect((await host.run('fail')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: 'Failure after insertion',
  });
  expect((await host.run('reject')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect(host.wire().filter((m) => m.method === 'session/resume')).toHaveLength(1);
  expect(
    host
      .wire()
      .filter((m) => m.method === 'initialize')
      .map((m) => m.params.protocolVersion),
  ).toEqual([2, 2]);
  expect(host.wire().filter((m) => m.method === 'session/prompt')).toHaveLength(3);
  expect(await host.turnTexts()).toEqual(['hello', 'fail']);
});

it('keeps an acknowledged v2 prompt active until cancellation completes', async () => {
  writeFileSync(join(host.cwd, 'v2'), '');
  const turn = host.run('block');
  await vi.waitFor(() => expect(host.wire().some((m) => m.method === 'session/prompt')).toBe(true));
  expect(host.acp.state(host.threadId).running).toBe(true);
  await host.runner.stop({ threadId: host.threadId } as never);
  expect((await turn).at(-1)).toMatchObject({ result: { aborted: true } });
  expect((await host.run('again')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
});

it('keeps only the final message revision and gates v2 background cancellation by capability', async () => {
  writeFileSync(join(host.cwd, 'v2'), '');
  const events = await host.run('revise');
  expect(
    messages(events)
      .filter((m) => m.role === 'assistant')
      .map((m) => m.content),
  ).toEqual(['final']);
  const background = await host.run('background');
  expect(background.filter((event) => event.type === EventType.TOOL_CALL_RESULT)).toMatchObject([
    { metadata: { status: 'completed' } },
    { metadata: { status: 'completed' } },
  ]);
  const tasks = () => host.acp.activity(host.threadId).tasks;
  await vi.waitFor(() => expect(tasks().find((item) => item.kind === 'terminal')?.entries[0]?.text).toBe('watching'));
  const [terminal, tool] = tasks();
  expect(tool.kind).toBe('tool_call');
  await expect(host.acp.act(host.threadId, tool.id, { type: 'cancel' })).rejects.toThrow();
  await host.acp.act(host.threadId, terminal.id, { type: 'cancel' });
  expect(host.wire().find((item) => item.method === 'terminal/cancel').params.terminalId).toBe('term');
  expect(tasks()).toHaveLength(0);
});

it.each(['v1', 'v2'])(
  'keeps an effort draft from changing a mode on ordinary send after preview eviction (%s)',
  async (variant) => {
    if (variant === 'v2') writeFileSync(join(host.cwd, 'v2'), '');
    const first = await host.acp.options(host.threadId);
    expect(first).toContainEqual(expect.objectContaining({ id: 'effort.native', category: 'thought_level' }));
    const other = await host.createAcp();
    await host.acp.options(other.id);
    expect(host.acp.state(host.threadId).harnessOptions).toBeUndefined();
    writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
    const before = applied().length;
    const events = await host.run('send my draft', {
      forwardedProps: {
        harnessOptions: { 'effort.native': 'high-v2' },
        harnessOptionCategories: { 'effort.native': 'thought_level' },
      },
    });
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' });
    expect(host.wire().some(({ method }) => method === 'session/prompt')).toBe(false);
    // The refused session is closed. The next discovery shows what the option has become.
    expect(await host.acp.options(host.threadId)).toContainEqual(
      expect.objectContaining({ id: 'effort.native', category: 'mode' }),
    );
    expect(applied().slice(before)).toEqual([]);
  },
);

it('checks the category the client saw against a session that is already in use', async () => {
  writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
  await host.run('one');
  const send = (category: string) =>
    host.run(category, {
      forwardedProps: {
        harnessOptions: { 'effort.native': 'high-v2' },
        harnessOptionCategories: { 'effort.native': category },
      },
    });
  expect((await send('thought_level')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: 'Unsupported agent setting.',
  });
  expect(applied()).toEqual([]);
  expect((await send('mode')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(applied()).toEqual([['effort.native', 'high-v2']]);
});

it.each([
  ['v1', 'mode'],
  ['v1', undefined],
  ['v2', undefined],
])(
  'applies a mode to an edit after a restart without discovery only if the client saw it (%s, category: %s)',
  async (variant, category) => {
    if (variant === 'v2') writeFileSync(join(host.cwd, 'v2'), '');
    await host.run('one');
    await restart();
    writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
    const seen = category ? { 'effort.native': category } : undefined;
    const events = await editFirst('edited', { 'effort.native': 'high-v2' }, seen);
    if (category) {
      expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
      expect(applied()).toEqual([['effort.native', 'high-v2']]);
      return;
    }
    // No session was live to say what the ID was, and an ID alone never selects a mode.
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' });
    expect(applied()).toEqual([]);
    expect(await host.turnTexts()).toEqual(['one']);
  },
);

it('keeps an effort draft from changing a mode on an edit while refreshed options are in flight', async () => {
  await host.run('one');
  await restart();
  expect(await host.acp.options(host.threadId)).toContainEqual(
    expect.objectContaining({ id: 'effort.native', category: 'thought_level' }),
  );
  const other = await host.createAcp();
  await host.acp.options(other.id);
  writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
  expect(await host.acp.options(host.threadId)).toContainEqual(
    expect.objectContaining({ id: 'effort.native', category: 'mode' }),
  );
  const before = applied().length;
  const events = await editFirst('edited', { 'effort.native': 'high-v2' }, { 'effort.native': 'thought_level' });
  expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' });
  expect(applied().slice(before)).toEqual([]);
});

it.each([
  [undefined, 'new'],
  ['thought_level', 'new'],
  ['mode', 'new'],
  ['mode', 'used'],
])(
  'enforces the Cloud model-only restriction after a model refresh (draft category %s, %s session)',
  async (category, session) => {
    const { CloudAcpSession } = await import('../../../cloud-host/cloud-acp-session');
    writeFileSync(join(host.cwd, 'effort-as-mode'), 'model');
    if (session === 'used') await host.run('zero');
    const events = await RunPolicyScope.run({ keys: {}, cloudAgent: () => 'fixture' }, () => {
      CloudAcpSession.bind(host.dir, host.threadId, host.cwd, 'antigravity');
      return RunPolicyScope.relayed.run(true, () =>
        host.run('one', {
          forwardedProps: {
            harnessOptions: { model: 'provider/second', 'effort.native': 'high-v2' },
            harnessOptionCategories: category ? { model: 'model', 'effort.native': category } : undefined,
          },
        }),
      );
    });
    // The model change passed admission. Only the option it turned into a mode is refused.
    expect(applied()).toEqual([['model', 'provider/second']]);
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
  },
);

it.each([false, true])(
  'does not silently replace the live Review mode during an edit (reselected %s)',
  async (explicit) => {
    const { threadId } = host;
    const mode = { mode: 'native-review' };
    await host.run('one', { forwardedProps: { harnessOptions: mode, harnessOptionCategories: { mode: 'mode' } } });
    expect(host.acp.state(threadId).harnessOptions).toContainEqual(
      expect.objectContaining({ id: 'mode', category: 'mode', current: 'native-review' }),
    );
    // The replacement process now advertises a different permission control.
    writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
    const events = await editFirst('edited', explicit ? mode : {}, explicit ? { mode: 'mode' } : undefined);
    const current = host.acp.state(threadId).harnessOptions?.filter((option) => option.category === 'mode');
    expect({ terminal: events.at(-1)?.type, turns: await host.turnTexts(), mode: current?.[0]?.current }).toEqual({
      terminal: EventType.RUN_ERROR,
      turns: ['one'],
      mode: 'native-review',
    });
  },
);

it.each(['v1', 'v2'])('blocks an edit when a live mode ID is reused for effort (%s)', async (variant) => {
  if (variant === 'v2') writeFileSync(join(host.cwd, 'v2'), '');
  writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
  await host.run('one', {
    forwardedProps: {
      harnessOptions: { 'effort.native': 'high-v2' },
      harnessOptionCategories: { 'effort.native': 'mode' },
    },
  });
  expect(host.acp.state(host.threadId).harnessOptions).toContainEqual(
    expect.objectContaining({ id: 'effort.native', category: 'mode', current: 'high-v2' }),
  );
  rmSync(join(host.cwd, 'effort-as-mode'));
  const events = await editFirst('edited', {});
  expect({ terminal: events.at(-1)?.type, turns: await host.turnTexts() }).toEqual({
    terminal: EventType.RUN_ERROR,
    turns: ['one'],
  });
});

it('refuses a first prompt if switching the model removes its permission mode', async () => {
  writeFileSync(join(host.cwd, 'effort-as-mode'), 'model');
  expect(await host.acp.options(host.threadId)).toContainEqual(expect.objectContaining({ id: 'mode' }));
  const events = await host.run('only with approval', {
    forwardedProps: {
      harnessOptions: { model: 'provider/second', mode: 'native-review' },
      harnessOptionCategories: { model: 'model', mode: 'mode' },
    },
  });
  expect(
    events.filter(({ type }) =>
      [EventType.RUN_STARTED, EventType.MESSAGES_SNAPSHOT, EventType.RUN_ERROR].includes(type),
    ),
  ).toMatchObject([
    { type: EventType.RUN_STARTED },
    { type: EventType.MESSAGES_SNAPSHOT, messages: [] },
    { type: EventType.RUN_ERROR },
  ]);
  expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: 'Unsupported agent setting.' });
  expect(await host.turnTexts()).toEqual([]);
  expect(applied()).toEqual([['model', 'provider/second']]);
});

it.each(['local', 'cloud'])('accepts an effort offered by the requested model (%s)', async (scope) => {
  const { CloudAcpSession } = await import('../../../cloud-host/cloud-acp-session');
  writeFileSync(join(host.cwd, 'effort-by-model'), '');
  // A session starts on the first model, which does not offer the requested effort yet.
  const other = await host.createAcp();
  expect(await host.acp.options(other.id)).toContainEqual(
    expect.objectContaining({ id: 'effort.native', choices: [{ id: 'low', name: 'Low' }] }),
  );
  const send = () =>
    host.run('one', {
      forwardedProps: {
        harnessOptions: { model: 'provider/second', 'effort.native': 'high-v2' },
        harnessOptionCategories: { model: 'model', 'effort.native': 'thought_level' },
      },
    });
  const events =
    scope === 'local'
      ? await send()
      : await RunPolicyScope.run({ keys: {}, cloudAgent: () => 'fixture' }, () => {
          CloudAcpSession.bind(host.dir, host.threadId, host.cwd, 'antigravity');
          return RunPolicyScope.relayed.run(true, send);
        });
  expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  expect(applied()).toEqual([
    ['model', 'provider/second'],
    ['effort.native', 'high-v2'],
  ]);
});

it('refuses a branch if the agent acknowledges a replacement mode without applying it', async () => {
  writeFileSync(join(host.cwd, 'v2'), '');
  writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
  await host.run('one');
  writeFileSync(join(host.cwd, 'ignore-mode-change'), '');
  const events = await editFirst('edited', { 'effort.native': 'high-v2' }, { 'effort.native': 'mode' });
  expect(events.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringContaining('permission mode'),
  });
  expect(await host.turnTexts()).toEqual(['one']);
});

/** The permission mode the fixture offers on this ACP version: the one it starts on and the one a test selects. */
function permissionMode(variant: string) {
  if (variant === 'v1') return { id: 'mode', initial: 'native-default', review: 'native-review' };
  writeFileSync(join(host.cwd, 'v2'), '');
  writeFileSync(join(host.cwd, 'effort-as-mode'), 'start');
  return { id: 'effort.native', initial: 'low', review: 'high-v2' };
}

/** Every prompt the agent received, in order. */
const sent = () =>
  host
    .wire()
    .filter(({ method }) => method === 'session/prompt')
    .map(({ params }) => params.prompt[0].text);

it.each(['v1', 'v2'])(
  'keeps the selected permission when the source disconnects during branch setup (%s)',
  async (variant) => {
    const { id, review } = permissionMode(variant);
    const connect = driver.connectAcp;
    let previous: driver.AcpDriver | undefined;
    vi.spyOn(driver, 'connectAcp').mockImplementation(async (...args) => {
      const next = await connect(...args);
      if (previous) {
        previous.close();
        await vi.waitFor(() => expect(host.acp.state(host.threadId).harnessOptions).toBeUndefined());
      } else previous = next;
      return next;
    });
    const selected = () => host.acp.state(host.threadId).harnessOptions?.find((o) => o.id === id)?.current;
    await host.run('one', {
      forwardedProps: { harnessOptions: { [id]: review }, harnessOptionCategories: { [id]: 'mode' } },
    });
    expect(selected()).toBe(review);
    expect((await editFirst('edited', {})).at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect({ mode: selected(), turns: await host.turnTexts() }).toEqual({ mode: review, turns: ['edited'] });
  },
);

it.each(['v1', 'v2'])('withholds an edit if the agent resets its permission mode first (%s)', async (variant) => {
  const { id, initial, review } = permissionMode(variant);
  await host.run('one', {
    forwardedProps: { harnessOptions: { [id]: review }, harnessOptionCategories: { [id]: 'mode' } },
  });
  expect(host.acp.state(host.threadId).harnessOptions).toContainEqual(expect.objectContaining({ id, current: review }));
  const hold = join(host.cwd, 'reset-after-mode');
  writeFileSync(hold, '');
  let candidate: driver.AcpDriver | undefined;
  const connect = driver.connectAcp;
  vi.spyOn(driver, 'connectAcp').mockImplementationOnce(async (...args) => {
    candidate = await connect(...args);
    return candidate;
  });
  let observedReset = false;
  const reset = async () => {
    expect(candidate?.options).toContainEqual(expect.objectContaining({ id, current: review }));
    rmSync(hold);
    await vi.waitFor(() =>
      expect(candidate?.options).toContainEqual(expect.objectContaining({ id, current: initial })),
    );
    observedReset = true;
  };
  const published = vi.spyOn(host.rows, 'publishPath');
  // The folder snapshot is the last wait before the prompt is sent. The new session has the mode by then.
  const ready = host.runner.beforePrompt.bind(host.runner);
  vi.spyOn(host.runner, 'beforePrompt').mockImplementation(async (threadId) => {
    if (candidate && !observedReset) await reset();
    return ready(threadId);
  });
  const events = await editFirst('edited', {});
  expect(observedReset).toBe(true);
  expect(events.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringContaining('permission mode'),
  });
  expect(sent()).toEqual(['one']);
  expect(published).not.toHaveBeenCalled();
  expect(await host.turnTexts()).toEqual(['one']);
  expect((await host.run('next')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(sent()).toEqual(['one', 'next']);
  expect(await host.turnTexts()).toEqual(['one', 'next']);
});

it('requires a permission mode only for the ordinary prompt that requested it', async () => {
  const { id, initial, review } = permissionMode('v1');
  const hold = join(host.cwd, 'reset-after-mode');
  const reset = async () => {
    rmSync(hold);
    await vi.waitFor(() =>
      expect(host.acp.state(host.threadId).harnessOptions).toContainEqual(
        expect.objectContaining({ id, current: initial }),
      ),
    );
  };
  const inReview = { forwardedProps: { harnessOptions: { [id]: review }, harnessOptionCategories: { [id]: 'mode' } } };
  writeFileSync(hold, '');
  expect((await host.run('one', inReview)).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  // The agent may leave the mode between turns. A prompt that does not ask for one is still sent.
  await reset();
  expect((await host.run('two')).at(-1)?.type).toBe(EventType.RUN_FINISHED);

  writeFileSync(hold, '');
  const ready = host.runner.beforePrompt.bind(host.runner);
  vi.spyOn(host.runner, 'beforePrompt')
    .mockImplementationOnce(ready)
    .mockImplementationOnce(async (threadId) => {
      await reset();
      return ready(threadId);
    });
  expect((await host.run('three', inReview)).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringContaining('permission mode'),
  });
  expect(sent()).toEqual(['one', 'two']);
  expect(await host.turnTexts()).toEqual(['one', 'two']);
});

it.each([
  ['v1', 'beginRun'],
  ['v2', 'beginRun'],
  ['v1', 'folder trust'],
  ['v2', 'folder trust'],
])('refuses the edit if the live agent exits during admission (%s, %s)', async (variant, stage) => {
  const { id, review } = permissionMode(variant);
  const connect = driver.connectAcp;
  let source!: driver.AcpDriver;
  vi.spyOn(driver, 'connectAcp').mockImplementationOnce(async (...args) => (source = await connect(...args)));
  const selected = () => host.acp.state(host.threadId).harnessOptions?.find((o) => o.id === id)?.current;
  await host.run('one', {
    forwardedProps: { harnessOptions: { [id]: review }, harnessOptionCategories: { [id]: 'mode' } },
  });
  expect(selected()).toBe(review);
  const disconnect = async () => {
    source.close();
    await vi.waitFor(() => expect(host.acp.state(host.threadId).harnessOptions).toBeUndefined());
  };
  if (stage === 'beginRun') {
    const begin = host.log.beginRun.bind(host.log);
    vi.spyOn(host.log, 'beginRun').mockImplementationOnce(async (...args) => {
      await disconnect();
      return begin(...args);
    });
  } else {
    host.trust.allowsExternalAgent.mockImplementationOnce(async () => {
      await disconnect();
      return true;
    });
  }
  const result = await editFirst('edited', {});
  expect(result.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: 'The agent disconnected before sending.' });
  expect(sent()).toEqual(['one']);
  expect(await host.turnTexts()).toEqual(['one']);
});

it.each(['ordinary', 'branch'])('respects a v1 mode reset observed before set_mode returns (%s)', async (flow) => {
  const review = { forwardedProps: { harnessOptions: { mode: 'native-review' } } };
  if (flow === 'branch') await host.run('one', review);
  writeFileSync(join(host.cwd, 'reset-before-reply'), '');
  const events = flow === 'ordinary' ? await host.run('first', review) : await editFirst('edited', {});
  expect(events.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringContaining('permission mode'),
  });
  const kept = flow === 'ordinary' ? [] : ['one'];
  expect(sent()).toEqual(kept);
  expect(await host.turnTexts()).toEqual(kept);
});

it('replaces a discovery preview that is evicted while an ordinary prompt is admitted', async () => {
  const other = await host.createAcp();
  expect(await host.acp.options(host.threadId)).not.toEqual([]);
  host.trust.allowsExternalAgent.mockImplementationOnce(async () => {
    await host.acp.options(other.id);
    expect(host.acp.state(host.threadId).harnessOptions).toBeUndefined();
    return true;
  });
  expect((await host.run('one')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(sent()).toEqual(['one']);
});

it.each(['kept', 'evicted during admission', 'evicted after model refusal'])(
  'never drops the mode a restored preview shows from an edit with saved settings (preview %s)',
  async (preview) => {
    const { threadId } = host;
    const other = await host.createAcp();
    const refused = preview === 'evicted after model refusal';
    await host.run('one', refused ? { forwardedProps: { harnessOptions: { model: 'provider/second' } } } : {});
    expect((await host.rows.get(threadId))?.acpSettings).toBeDefined();
    await restart();
    if (refused) refuse('provider/second', () => 'Model unavailable');
    // The agent restores Review with the session. A new session starts on its default.
    writeFileSync(join(host.cwd, 'restore-review'), '');
    const review = expect.objectContaining({ id: 'mode', current: 'native-review' });
    expect(await host.acp.options(threadId)).toContainEqual(review);
    if (preview === 'kept') {
      expect((await editFirst('edited')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
      expect(applied()).toEqual([['mode', 'native-review']]);
      expect(host.acp.state(threadId).harnessOptions).toContainEqual(review);
      expect(await host.turnTexts()).toEqual(['edited']);
      return;
    }
    host.trust.allowsExternalAgent.mockImplementationOnce(async () => {
      await host.acp.options(other.id);
      expect(host.acp.state(threadId).harnessOptions).toBeUndefined();
      return true;
    });
    // Nothing else holds the mode, so the edit is refused instead of running on the default.
    expect((await editFirst('edited')).at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      message: 'The agent disconnected before sending.',
    });
    expect(sent()).toEqual(['one']);
    expect(await host.turnTexts()).toEqual(['one']);
  },
);

it.each([
  ['v1', 'branch history'],
  ['v2', 'branch history'],
  ['v1', 'trust'],
  ['v2', 'trust'],
  ['v1', 'routing'],
])('refuses a send if its session exits during %s %s', async (variant, stage) => {
  const branch = stage === 'branch history';
  const { id, review } = permissionMode(variant);
  const connect = driver.connectAcp;
  let source!: driver.AcpDriver;
  vi.spyOn(driver, 'connectAcp').mockImplementationOnce(async (...args) => (source = await connect(...args)));
  await host.run('one', {
    forwardedProps: { harnessOptions: { [id]: review }, harnessOptionCategories: { [id]: 'mode' } },
  });
  const disconnect = async () => {
    expect(host.acp.state(host.threadId).harnessOptions).toContainEqual(
      expect.objectContaining({ id, current: review }),
    );
    source.close();
    await vi.waitFor(() => expect(host.acp.state(host.threadId).harnessOptions).toBeUndefined());
  };
  let piKitBranch;
  if (branch) {
    // Resolve the target before installing the spy so the disconnect happens inside the send.
    const first = messages(await host.replay()).find((m) => m.role === 'user')!;
    const { revision } = await host.tree.tree(host.threadId);
    piKitBranch = { turnId: first.id, cut: 'before', expectedRevision: revision };
    const load = host.threads.savedHistory.bind(host.threads);
    vi.spyOn(host.threads, 'savedHistory').mockImplementationOnce(async (row) => {
      await disconnect();
      return load(row);
    });
  } else if (stage === 'routing') {
    const get = host.rows.get.bind(host.rows);
    vi.spyOn(host.rows, 'get').mockImplementationOnce(async (threadId) => {
      await disconnect();
      return get(threadId);
    });
  } else {
    host.trust.allowsExternalAgent.mockImplementationOnce(async () => {
      await disconnect();
      return true;
    });
  }
  const events = await host.run('two', { forwardedProps: { piKitBranch } });
  expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: 'The agent disconnected before sending.' });
  expect(sent()).toEqual(['one']);
  expect(await host.turnTexts()).toEqual(['one']);
});

it.each(['v1', 'v2'])(
  'replaces an evicted discovery preview during the first folder snapshot (%s)',
  async (variant) => {
    if (variant === 'v2') writeFileSync(join(host.cwd, 'v2'), '');
    const other = await host.createAcp();
    expect(await host.acp.options(host.threadId)).not.toEqual([]);
    let evicted = false;
    host.snapshot.mockImplementationOnce(async () => {
      await host.acp.options(other.id);
      evicted = host.acp.state(host.threadId).harnessOptions === undefined;
    });
    const result = await host.run('one');
    expect(evicted).toBe(true);
    expect(result.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
    expect(sent()).toEqual(['one']);
  },
);
