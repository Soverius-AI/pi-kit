import '../../../app/telemetry-off';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BaseEvent, EventType } from '@ag-ui/core';
import { isTerminal } from '@pi-kit/pi-adapter';
import { acpProviderRegistry } from '@pi-kit/protocol';
import { beforeEach, expect, it, vi } from 'vitest';
import { RunPolicyScope } from '../../../pi/run-policy';
import * as loader from '../../../pi/load-pi';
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
  expect(host.wire().find((item) => item.method === 'session/' + method).params.sessionId).toBe(original);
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
  const controller = new AcpProvidersController(host.config as never);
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
