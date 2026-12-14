import '../../../app/telemetry-off';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BaseEvent, EventType } from '@ag-ui/core';
import { isTerminal } from '@pi-kit/pi-adapter';
import { changeCustomAcpAgent } from '@pi-kit/service-host';
import { acpProviderRegistry } from '@pi-kit/protocol';
import { beforeEach, expect, it, vi } from 'vitest';
import { RunPolicyScope } from '../../../pi/run-policy';
import * as loader from '../../../pi/load-pi';
import { AntigravityActivity } from './antigravity-activity';
import { AcpProvidersController } from './acp-providers.controller';
import { AguiService } from '../../agui.service';
import { type EngineHost, messages, setupEngineHost } from '../../testing/engine-host.testing';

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

it('retains read-only history after death without resume support', async () => {
  await host.run('one');
  expect((await host.run('die')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  writeFileSync(join(host.cwd, 'no-load'), '');
  expect((await host.run('two')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/read-only/),
  });
  expect((await host.threads.open(host.threadId)).historyOnly).toBe(true);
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
