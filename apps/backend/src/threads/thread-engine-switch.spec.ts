import '../app/telemetry-off';
import * as loader from '../pi/load-pi';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventType } from '@ag-ui/core';
import { isInterrupt } from '@pi-kit/pi-adapter';
import { beforeEach, expect, it, vi } from 'vitest';
import { readSession } from '../pi/session-files';
import { RunPolicyScope } from '../pi/run-policy';
import {
  acpHarness,
  barrier,
  type EngineHost,
  messages,
  piHarness,
  setupEngineHost,
} from '../agui/testing/engine-host.testing';
import { failImportCommit } from './pi-import.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../agui/testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
});

it('keeps one conversation across two ACP providers, Pi and back, without duplicating prompts or forwarding tool output', async () => {
  const id = host.threadId;
  vi.stubEnv('PI_KIT_FREEHAND_ACP_PATH', process.execPath);
  const freehand = { kind: 'acp', agentId: 'freehand' } as const;
  const lastPrompt = () =>
    host
      .wire()
      .filter((m) => m.method === 'session/prompt')
      .at(-1).params.prompt[0].text;
  expect((await host.run('alpha')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(await host.threads.patch(id, { harness: freehand })).toMatchObject({ id, harness: freehand });
  expect((await host.run('check')).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  expect(lastPrompt()).toContain('answer alpha');
  expect(lastPrompt()).toMatch(/New user message\ncheck$/);
  expect(await host.turnTexts()).toEqual(['alpha', 'check']);
  await host.threads.patch(id, { harness: acpHarness });
  expect((await host.run('invalid', { forwardedProps: { harnessOptions: { invalid: 'bad' } } })).at(-1)?.type).toBe(
    EventType.RUN_ERROR,
  );
  expect((await host.rows.get(id))?.acpSessionId).toBeNull();
  expect((await host.run('gamma')).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  const prompt = lastPrompt();
  expect(prompt).toContain('answer alpha');
  expect(prompt).toContain('check');
  expect(prompt).toContain('done');
  expect(prompt).not.toContain('test-ok');
  await host.run('delta');
  expect(lastPrompt()).toBe('delta');
  const nativeThread = await host.threads.patch(id, { harness: piHarness });
  expect(nativeThread.id).toBe(id);
  expect((await readSession(nativeThread.sessionPath!)).id).toBe(id);
  expect(await host.turnTexts()).toEqual(['alpha', 'check', 'gamma', 'delta']);
  const nativeTree = await host.tree.tree(id);
  expect(nativeTree.readOnly).toBeUndefined();
  expect(nativeTree.turns).toBe(4);
  expect(nativeTree.rows.some((row) => row.kind === 'turn' && row.endId)).toBe(true);
  await host.threads.patch(id, { harness: freehand });
  expect(await host.tree.tree(id)).toMatchObject({ branchMode: 'portable', turns: 4 });
  expect((await host.run('epsilon')).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  expect(lastPrompt()).toContain('answer delta');
  expect(lastPrompt()).not.toContain('test-ok');
  const back = await host.threads.patch(id, { harness: piHarness });
  expect(back.sessionPath).toBe(nativeThread.sessionPath);
  expect(await host.turnTexts()).toEqual(['alpha', 'check', 'gamma', 'delta', 'epsilon']);
  await host.threads.patch(id, { harness: acpHarness });
  await host.threads.remove(id);
  await expect(readSession(nativeThread.sessionPath!)).rejects.toThrow();
}, 20000);

it('rejects engine changes on relayed requests, active runs, pending approvals and unknown adapters', async () => {
  const change = () => host.threads.patch(host.threadId, { harness: { kind: 'acp', agentId: 'codex' } });
  await expect(RunPolicyScope.relayed.run(true, change)).rejects.toThrow(/local host/);
  await expect(host.threads.patch(host.threadId, { harness: { kind: 'acp', agentId: 'unknown' } })).rejects.toThrow(
    /Unknown/,
  );
  await host.log.beginRun(host.threadId, 'active');
  await expect(change()).rejects.toThrow(/current run/);
  await host.log.endRun('active', 'finished');
  expect(isInterrupt((await host.run('ask')).at(-1)!)).toBe(true);
  await expect(change()).rejects.toThrow(/approval/);
  expect((await host.rows.get(host.threadId))?.harness.kind).toBe('acp');
});

async function parkedPi() {
  await host.run('before');
  await host.threads.patch(host.threadId, { harness: piHarness });
  expect(await host.turnTexts()).toEqual(['before']);
  await host.threads.patch(host.threadId, { harness: acpHarness });
}

it('keeps the ACP handoff pending until an accepted turn, even across a restart', async () => {
  await parkedPi();
  writeFileSync(join(host.cwd, 'reject-next-prompt'), '');
  expect((await host.run('declined')).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect((await host.rows.get(host.threadId))?.acpSessionId).toBeNull();
  await host.runner.onModuleDestroy();
  await host.start();
  expect((await host.run('retry')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  const prompts = () =>
    host
      .wire()
      .filter((m) => m.method === 'session/prompt')
      .map((m) => m.params.prompt[0].text);
  expect(prompts().at(-1)).toContain('answer before');
  expect((await host.rows.get(host.threadId))?.acpSessionId).toBeTruthy();
  await host.run('next');
  expect(prompts().at(-1)).toBe('next');
}, 20000);

it('does not modify the parked Pi session when a binding update fails', async () => {
  await parkedPi();
  await host.run('after');
  expect(await host.turnTexts()).toEqual(['before', 'after']);
  vi.spyOn(host.rows, 'changeEngine').mockResolvedValueOnce(false);
  await expect(host.threads.patch(host.threadId, { harness: piHarness })).rejects.toThrow(/thread changed/i);
  expect((await host.rows.get(host.threadId))?.harness).toEqual(acpHarness);
  await host.threads.patch(host.threadId, { harness: piHarness });
  expect(await host.turnTexts()).toEqual(['before', 'after']);
}, 20000);

it.each([false, true])(
  'recovers a published Pi import after a failed commit and restart (additional turn = %s)',
  async (append) => {
    await parkedPi();
    await host.run('after');
    const parked = (await host.rows.get(host.threadId))!.parkedSessionPath!;
    const before = readFileSync(parked, 'utf8');
    await failImportCommit(host, () => readFileSync(parked, 'utf8') !== before);
    expect((await host.rows.get(host.threadId))?.harness).toEqual(acpHarness);
    const published = readFileSync(parked, 'utf8');
    // Two real turns may have identical content. Only the already published one is recovered.
    if (append) await host.run('after');
    await host.threads.patch(host.threadId, { harness: piHarness });
    expect(await host.turnTexts()).toEqual(append ? ['before', 'after', 'after'] : ['before', 'after']);
    const native = readFileSync(parked, 'utf8');
    expect(native.startsWith(published)).toBe(true);
    if (!append) expect(native).toBe(published);
  },
  20000,
);

it('retains ACP tool output in the UI across a Pi reconnect without putting it into model history', async () => {
  host.threadId = (await host.createAcp()).id;
  await host.run('check');
  expect(messages(await host.replay()).some((m) => m.role === 'tool' && JSON.stringify(m).includes('test-ok'))).toBe(
    true,
  );
  await host.threads.patch(host.threadId, { harness: piHarness });
  expect(await host.turnTexts()).toEqual(['check']);
  expect(messages(await host.replay()).some((m) => m.role === 'tool')).toBe(true);
  expect(JSON.stringify(await host.log.read(host.threadId))).toContain('test-ok');
  const native = await host.rows.get(host.threadId);
  expect(readFileSync(native!.sessionPath!, 'utf8')).not.toContain('test-ok');
  expect(JSON.stringify(await host.threads.engineHistory(host.threadId))).not.toContain('test-ok');
  await host.threads.remove(host.threadId);
  expect((await host.rows.engineDisplay(host.threadId)).size).toBe(0);
}, 20000);

it('a sandbox binding refuses a local unsandboxed engine', async () => {
  const draft = await host.threads.create(host.cwd);
  host.protection.bindings.set(draft.id, {
    version: 1,
    mode: 'sandboxed',
    generation: 1,
    experimentalWindowsAccepted: false,
  });
  await expect(host.threads.patch(draft.id, { harness: { kind: 'acp', agentId: 'codex' } })).rejects.toThrow(
    /sandbox/i,
  );
  expect((await host.rows.get(draft.id))?.harness.kind).toBe('pi');
}, 20000);

// Hold the repository write under the same gate as a real engine switch.
async function overlap(target: typeof piHarness | { kind: 'acp'; agentId: string }) {
  const started = barrier();
  const release = barrier();
  const prepared = barrier();
  const change = host.rows.changeEngine.bind(host.rows);
  vi.spyOn(host.rows, 'changeEngine').mockImplementationOnce(async (...args) => {
    started.resolve();
    await release.promise;
    return change(...args);
  });
  const switchEngine = host.threads.patch(host.threadId, { harness: target });
  await started.promise;
  const prepare = host.acp.prepare.bind(host.acp);
  vi.spyOn(host.acp, 'prepare').mockImplementationOnce((context) => {
    const run = prepare(context);
    prepared.resolve();
    return run;
  });
  const pending = expect(host.run('queued during change')).rejects.toThrow(/engine changed/i);
  await prepared.promise;
  expect((await host.rows.get(host.threadId))?.harness).toEqual(acpHarness);
  release.resolve();
  await switchEngine;
  return await pending;
}

it.each([piHarness, { kind: 'acp' as const, agentId: 'codex' }])(
  'refuses to deliver an already selected ACP prompt after a concurrent switch to %j',
  async (target) => {
    vi.stubEnv('PI_KIT_CODEX_ACP_PATH', process.execPath);
    await overlap(target);
    expect((await host.rows.get(host.threadId))?.harness).toEqual(target);
    expect(await host.log.lastRun(host.threadId)).toBeUndefined();
  },
  15000,
);

it('waits for the model picker to finish opening Pi before switching an idle draft', async () => {
  host.threadId = (await host.threads.create(host.cwd)).id;
  const start = barrier();
  const finish = barrier();
  host.pi.open.mockImplementationOnce(async () => {
    start.resolve();
    await finish.promise;
    return { threadId: host.threadId, sessionFile: join(host.dir, 'assigned-by-pi.jsonl') };
  });
  const opening = host.threads.openSession(host.threadId);
  await start.promise;
  const pending = host.threads.patch(host.threadId, { harness: acpHarness });
  await vi.waitFor(() =>
    expect((host.threads as unknown as { switching: Set<string> }).switching.has(host.threadId)).toBe(true),
  );
  expect((await host.rows.get(host.threadId))?.harness.kind).toBe('pi');
  finish.resolve();
  await opening;
  expect((await pending).harness).toEqual(acpHarness);
  expect((await host.rows.get(host.threadId))?.parkedSessionPath).toBe(join(host.dir, 'assigned-by-pi.jsonl'));
  expect(host.pi.dispose).toHaveBeenCalledWith(host.threadId);
});
