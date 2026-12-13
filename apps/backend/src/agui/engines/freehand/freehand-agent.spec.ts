import '../../../app/telemetry-off';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { EventType } from '@ag-ui/core';
import { beforeEach, expect, it } from 'vitest';
import { RunPolicyScope } from '../../../pi/run-policy';
import { hydrateThread } from '../../thread-hydration';
import { type EngineHost, messages, setupEngineHost } from '../../testing/engine-host.testing';
import { scriptedModel } from '../../testing/scripted-model.testing';

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
});

it('routes Freehand through the local runner, resumes its bound model, and replays after checkpoint loss', async () => {
  const contexts = await scriptedModel(host.dir);
  const detail = await host.createFreehand();
  expect(detail).toMatchObject({ sessionPath: null, harness: { kind: 'freehand' } });
  host.threadId = detail.id;
  const first = await host.run('check', { forwardedProps: { harnessOptions: { model: 'offline/test' } } });
  expect(first.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
  expect(hydrateThread(first).view.statuses['Freehand']).toBe('Freehand · ↑ 22 · ↓ 8 · $0.04');
  expect(first).toContainEqual(
    expect.objectContaining({ type: EventType.TOOL_CALL_RESULT, content: expect.stringContaining('test-ok') }),
  );
  expect((await host.threads.open(host.threadId)).freehandModel).toBe('offline/test');
  await host.runner.onModuleDestroy();
  await host.start();
  expect((await host.run('continue')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(JSON.stringify(contexts[2])).toContain('test-ok');
  expect(
    (await host.run('switch', { forwardedProps: { harnessOptions: { model: 'other/test' } } })).at(-1),
  ).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/switch models/),
  });
  expect(host.freehandSessions()).toHaveLength(1);
  rmSync(join(host.dir, host.freehandSessions()[0], 'state.json'));
  expect((await host.run('lost')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/checkpoint/),
  });
  expect(contexts).toHaveLength(3);
  const history = messages(await host.replay());
  expect(history.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['check', 'continue']);
  expect(host.pi.open).not.toHaveBeenCalled();
  await host.threads.remove(host.threadId);
  expect(host.freehandSessions()).toEqual([]);
});

it('blocks non-local, untrusted, restricted or unconfigured Freehand runs before accepting input', async () => {
  await expect(RunPolicyScope.relayed.run(true, host.createFreehand)).rejects.toThrow(/local host/);
  host.threadId = (await host.createFreehand()).id;
  await expect(RunPolicyScope.relayed.run(true, () => host.run('remote'))).rejects.toThrow(/local host/);
  host.trust.allowsExternalAgent.mockResolvedValueOnce(false);
  expect((await host.run('untrusted')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/Trust/),
  });
  host.pi.admitRun.mockResolvedValueOnce({} as never);
  expect((await host.run('restricted')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/policy/),
  });
  expect((await host.run('no model')).at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: expect.stringMatching(/Select a model/),
  });
  expect(host.freehandSessions()).toEqual([]);
  expect(messages(await host.replay())).toEqual([]);
});

it('binds provider-qualified models with identical IDs and reuses the original provider', async () => {
  const selected: string[] = [];
  await scriptedModel(host.dir, selected);
  host.threadId = (await host.createFreehand()).id;
  expect(
    (await host.run('provider', { forwardedProps: { harnessOptions: { model: 'custom/test' } } })).at(-1)?.type,
  ).toBe(EventType.RUN_FINISHED);
  expect((await host.threads.open(host.threadId)).freehandModel).toBe('custom/test');
  await host.runner.onModuleDestroy();
  await host.start();
  expect((await host.run('resume')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(selected).toEqual(['custom', 'custom', 'custom']);
  host.threadId = (await host.createFreehand()).id;
  expect(
    (await host.run('virtual', { forwardedProps: { harnessOptions: { model: 'router/test' } } })).at(-1)?.type,
  ).toBe(EventType.RUN_ERROR);
  expect(selected).toHaveLength(3);
});
