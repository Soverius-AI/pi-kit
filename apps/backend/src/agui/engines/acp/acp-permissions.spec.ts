import '../../../app/telemetry-off';
import { randomUUID } from 'node:crypto';
import { EventType, type RunAgentInput } from '@ag-ui/core';
import { isInterrupt } from '@pi-kit/pi-adapter';
import { beforeEach, expect, it, vi } from 'vitest';
import { RunPolicyScope } from '../../../pi/run-policy';
import { permissionChoices } from './acp-session';
import { LogCompactor } from '../../log-compactor';
import { AcpRun } from './acp-agent';
import { barrier, type EngineHost, messages, setupEngineHost } from '../../testing/engine-host.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../../testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
});

it.each([
  [0, 'ok:17'],
  [1, 'deny:8'],
] as const)('resumes option %i once and keeps tool activity through replay and compaction', async (index, optionId) => {
  const first = await host.run('ask');
  expect(first.at(-1)).toMatchObject({ outcome: { type: 'interrupt' } });
  expect(first.map((e) => e.type)).toContain(EventType.REASONING_MESSAGE_CONTENT);
  expect(first).toContainEqual(expect.objectContaining({ activityType: 'pi.diff' }));
  expect(isInterrupt((await host.replay()).at(-1)!)).toBe(true);
  const detail = await host.threads.open(host.threadId);
  expect(detail.sessionPath).toBeNull();
  expect(JSON.stringify(detail)).not.toContain('server-private-id');
  expect(detail.waiting).toBe(true);
  const dialog = detail.state.dialog!;
  expect(dialog.options).toEqual(['Allow once', 'Deny once']);
  const answer = { interruptId: dialog.id, status: 'resolved' as const, payload: { value: dialog.options![index] } };
  expect(isInterrupt((await host.run('', { resume: [answer, answer] })).at(-1)!)).toBe(true);
  expect(host.wire().some(({ id }) => id === 900)).toBe(false);
  const second = await host.run('', { resume: [answer] });
  expect(second).toContainEqual(expect.objectContaining({ type: EventType.TOOL_CALL_RESULT, content: optionId }));
  expect((await host.run('', { resume: [answer] })).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect(host.wire().filter(({ id }) => id === 900)).toHaveLength(1);
  const simple = await host.run('again', { forwardedProps: { harnessOptions: { 'effort.native': 'high-v2' } } });
  expect(simple.some((e) => e.type === EventType.REASONING_START)).toBe(false);
  expect(host.wire().find(({ method }) => method === 'session/set_config_option').params.value).toBe('high-v2');
  expect(host.wire().find(({ method }) => method === 'session/new').params.cwd).toBe(host.cwd);
  expect(host.wire().filter(({ method }) => method === 'session/new')).toHaveLength(1);
  expect(host.snapshot).toHaveBeenCalledWith(host.threadId);
  expect(host.pi.admitRun).toHaveBeenCalledWith(host.threadId);
  expect(host.pi.open).not.toHaveBeenCalled();
  await new LogCompactor(host.log, { maxRows: 1, keepRuns: 1 }).compact(host.threadId);
  expect(
    messages(await host.replay())
      .filter((m) => m.role === 'user')
      .map((m) => m.content),
  ).toEqual(['ask', 'again']);
  expect(messages(await host.replay())).toContainEqual(
    expect.objectContaining({ role: 'reasoning', content: 'thinking' }),
  );
  expect(messages(await host.replay())).toContainEqual(expect.objectContaining({ role: 'tool', content: optionId }));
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

it('stops only the matching suspended ACP prompt and removes its approval from replay', async () => {
  await host.run('ask');
  const runId = (await host.log.lastRun(host.threadId))!.runId;
  expect(host.acp.state(host.threadId).suspendedRunId).toBe(runId);
  expect(await host.runner.stop({ threadId: host.threadId, runId: randomUUID() } as never)).toBe(false);
  expect(host.acp.state(host.threadId).dialogs).toHaveLength(1);
  expect(await host.runner.stop({ threadId: host.threadId, runId } as never)).toBe(true);
  await vi.waitFor(() =>
    expect(host.wire()).toContainEqual(
      expect.objectContaining({ id: 900, result: { outcome: { outcome: 'cancelled' } } }),
    ),
  );
  expect(host.acp.state(host.threadId).dialogs).toHaveLength(0);
  expect((await host.replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
  expect((await host.log.lastRun(host.threadId))?.status).toBe('aborted');
  expect(messages(await host.replay())).toContainEqual(
    expect.objectContaining({ role: 'tool', content: expect.stringMatching(/aborted/) }),
  );
});

it('never selects a stale option carried by a cancelled answer', async () => {
  await host.run('ask');
  const dialog = (await host.threads.open(host.threadId)).state.dialog!;
  const events = await host.run('', {
    resume: [{ interruptId: dialog.id, status: 'cancelled', payload: { value: dialog.options![0] } }],
  });
  expect(host.wire().find(({ id }) => id === 900).result).toEqual({ outcome: { outcome: 'cancelled' } });
  expect(events.at(-1)).toMatchObject({ result: { aborted: true } });
});

it.each([
  [0, 'ok:17'],
  [1, 'deny:8'],
] as const)('lets a paired device replay and answer option %i on an existing host session', async (index, optionId) => {
  await host.run('ask');
  const dialog = (await host.threads.open(host.threadId)).state.dialog!;
  const resume = [{ interruptId: dialog.id, status: 'resolved' as const, payload: { value: dialog.options![index] } }];
  expect(isInterrupt((await RunPolicyScope.relayed.run(true, host.replay)).at(-1)!)).toBe(true);
  const remote = () => RunPolicyScope.relayed.run(true, () => host.run('ignored history', { resume }));
  const result = await remote();
  expect(result).toContainEqual(expect.objectContaining({ type: EventType.TOOL_CALL_RESULT, content: optionId }));
  await expect(remote()).rejects.toThrow(/pending approval/);
  expect(host.wire().filter((item) => item.method === 'session/prompt')).toHaveLength(1);
  expect(host.wire().filter((item) => item.id === 900)).toHaveLength(1);
  expect(host.wire().filter((item) => item.method === 'session/new')).toHaveLength(1);
  expect((await host.threads.open(host.threadId)).waiting).toBe(false);
});

it('answers a local permission through Cloud without admitting another model turn', async () => {
  await host.run('ask');
  const dialog = (await host.threads.open(host.threadId)).state.dialog!;
  const cloud = (resume: RunAgentInput['resume']) =>
    RunPolicyScope.relayed.run(true, () =>
      RunPolicyScope.run({ keys: {}, localModelsDisabled: true }, () => host.run('ignored', { resume })),
    );
  const entry = { interruptId: dialog.id, status: 'resolved' as const, payload: { value: dialog.options![0] } };
  await expect(cloud([])).rejects.toThrow(/pending approval/);
  const result = await cloud([entry]);
  expect(result).toContainEqual(expect.objectContaining({ type: EventType.TOOL_CALL_RESULT, content: 'ok:17' }));
  await expect(cloud([entry])).rejects.toThrow(/pending approval/);
  expect(host.pi.admitRun).toHaveBeenCalledTimes(1);
  expect(host.wire().filter((item) => item.method === 'session/prompt')).toHaveLength(1);
  expect(host.wire().filter((item) => item.id === 900)).toHaveLength(1);
});

it('refuses stale, unknown and duplicate peer replies before opening a run and accepts cancellation', async () => {
  await host.run('ask');
  const first = (await host.log.lastRun(host.threadId))?.runId;
  const dialog = (await host.threads.open(host.threadId)).state.dialog!;
  const entry = { interruptId: dialog.id, status: 'resolved' as const, payload: { value: dialog.options![0] } };
  for (const resume of [
    [],
    [entry, entry],
    [{ ...entry, interruptId: 'other' }],
    [{ ...entry, payload: { value: 'not an option' } }],
  ]) {
    await expect(RunPolicyScope.relayed.run(true, () => host.run('ignored', { resume }))).rejects.toThrow(
      /pending approval/,
    );
  }
  expect(host.wire().some((item) => item.id === 900)).toBe(false);
  expect((await host.log.lastRun(host.threadId))?.runId).toBe(first);
  await RunPolicyScope.relayed.run(true, () =>
    host.run('', { resume: [{ interruptId: dialog.id, status: 'cancelled' }] }),
  );
  expect(host.wire().find((item) => item.id === 900).result.outcome).toEqual({ outcome: 'cancelled' });
});

it('stops ACP while the interrupt is still being persisted', async () => {
  const saving = barrier();
  const release = barrier();
  const endRun = host.log.endRun.bind(host.log);
  vi.spyOn(host.log, 'endRun').mockImplementationOnce(async (...args) => {
    saving.resolve();
    await release.promise;
    return endRun(...args);
  });
  const stop = vi.spyOn(AcpRun.prototype, 'stop');
  const running = host.run('ask');
  await saving.promise;
  const stopping = host.runner.stop({ threadId: host.threadId } as never);
  try {
    await vi.waitFor(() => expect(stop).toHaveBeenCalled());
  } finally {
    release.resolve();
  }
  const [results, accepted] = await Promise.all([running, stopping]);
  expect(isInterrupt(results.at(-1)!)).toBe(true);
  expect(accepted).toBe(true);
  expect((await host.threads.open(host.threadId)).waiting).toBe(false);
  expect((await host.replay()).at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
  expect(await host.runner.stop({ threadId: host.threadId } as never)).toBe(false);
  expect((await host.run('next')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
}, 20000);
