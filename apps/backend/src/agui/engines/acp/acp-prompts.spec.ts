import '../../../app/telemetry-off';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyEvents } from '@ag-ui/client';
import { type BaseEvent, EventType } from '@ag-ui/core';
import { firstValueFrom, from, toArray } from 'rxjs';
import { beforeEach, expect, it, vi } from 'vitest';
import { type EngineHost, messages, setupEngineHost } from '../../testing/engine-host.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../../testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
});

async function expectPrompts(...expected: string[]) {
  const dispatched = host
    .wire()
    .filter(({ method }) => method === 'session/prompt')
    .map(({ params }) => params.prompt[0].text);
  const history = messages(await host.replay())
    .filter((message) => message.role === 'user')
    .map((message) => message.content);
  expect(dispatched).toEqual(expected);
  expect(history).toEqual(expected);
}

it.each([1, 2])('rejects branch targets before dispatch or logging on ACP v%i', async (version) => {
  if (version === 2) writeFileSync(join(host.cwd, 'v2'), '');
  await host.run('one');
  await host.run('two');
  const first = messages(await host.replay()).find((message) => message.role === 'user')!;
  const last = await host.log.lastRun(host.threadId);
  await expect(host.run('edited', { forwardedProps: { piKitBranchFrom: first.id } })).rejects.toThrow(/cannot branch/);
  expect(await host.log.lastRun(host.threadId)).toEqual(last);
  await expectPrompts('one', 'two');
});

it('refuses reused message ids before dispatch so two prompts cannot collapse into one turn', async () => {
  const send = (content: string) => host.run(content, { messages: [{ role: 'user', id: 'same', content }] });
  await send('alpha');
  await expect(send('beta')).rejects.toThrow(/new message id/);
  await expectPrompts('alpha');
});

it('keeps a prompt denied by folder trust out of the stream and subsequent snapshots', async () => {
  await host.run('one');
  host.trust.allowsExternalAgent.mockResolvedValueOnce(false);
  const denied = await host.run('two');
  expect(denied[0].type).toBe(EventType.RUN_STARTED);
  expect(denied.at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect(JSON.stringify(denied)).not.toContain('two');
  await host.run('three');
  await expectPrompts('one', 'three');
});

it('rejects a second local prompt before it can replace an outstanding approval', async () => {
  await host.run('ask');
  const dialog = (await host.threads.open(host.threadId)).state.dialog!;
  const first = await host.log.lastRun(host.threadId);
  await expect(host.run('second')).rejects.toThrow(/pending approval/);
  expect(await host.log.lastRun(host.threadId)).toEqual(first);
  expect((await host.threads.open(host.threadId)).state.dialog).toEqual(dialog);
  await host.run('', {
    resume: [{ interruptId: dialog.id, status: 'resolved', payload: { value: dialog.options![0] } }],
  });
  await expectPrompts('ask');
});

it.each(['ask', 'block'])('waits for the agent to cancel %s before allowing an immediate retry', async (text) => {
  writeFileSync(join(host.cwd, 'slow-cancel'), '');
  const turn = host.run(text);
  if (text === 'ask') await turn;
  else await vi.waitFor(() => expect(host.wire().some(({ method }) => method === 'session/prompt')).toBe(true));
  const stopping = host.runner.stop({ threadId: host.threadId } as never);
  if (text === 'ask') {
    await vi.waitFor(() => expect(host.acp.state(host.threadId).running).toBe(true));
    expect(await host.runner.isRunning({ threadId: host.threadId } as never)).toBe(true);
  }
  expect(await stopping).toBe(true);
  expect(host.acp.state(host.threadId).running).toBe(false);
  expect((await host.run('after-stop')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  if (text === 'block') expect((await turn).at(-1)).toMatchObject({ result: { aborted: true } });
  await expectPrompts(text, 'after-stop');
  expect(
    host
      .wire()
      .filter(({ method }) => method === 'initialize')
      .map(({ params }) => params.protocolVersion),
  ).toEqual([2, 1]);
});

it('closes an unresponsive agent after the cancellation timeout and reopens its session on retry', async () => {
  writeFileSync(join(host.cwd, 'ignore-cancel'), '');
  const turn = host.run('block');
  await vi.waitFor(() => expect(host.wire().some(({ method }) => method === 'session/prompt')).toBe(true));
  expect(await host.runner.stop({ threadId: host.threadId } as never)).toBe(true);
  expect((await turn).at(-1)).toMatchObject({ result: { aborted: true } });
  expect((await host.run('retry')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(host.wire().filter(({ method }) => method === 'session/load')).toHaveLength(1);
  await expectPrompts('block', 'retry');
});

it.each(['resume', 'load'])(
  'stopping session/%s allows another attempt to restore the original session',
  async (method) => {
    await host.run('one');
    const original = (await host.rows.get(host.threadId))?.acpSessionId;
    await host.runner.onModuleDestroy();
    if (method === 'resume') writeFileSync(join(host.cwd, 'resume'), '');
    const pause = join(host.cwd, 'pause-restore');
    writeFileSync(pause, '');
    await host.start();
    const running = host.run('two');
    await vi.waitFor(() => expect(host.wire().some((e) => e.method === 'session/' + method)).toBe(true));
    expect(await host.runner.stop({ threadId: host.threadId } as never)).toBe(true);
    expect((await running).at(-1)).toMatchObject({ result: { aborted: true } });
    expect((await host.threads.open(host.threadId)).historyOnly).toBe(false);
    rmSync(pause);
    expect((await host.run('three')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(
      host
        .wire()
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
  host.snapshot.mockClear();
  host.snapshot.mockImplementationOnce(() => gate);
  return release;
}

it('does not record a prompt when the idle agent disconnects during the snapshot', async () => {
  await host.run('one');
  const release = pauseSnapshot();
  const running = host.run('two');
  await vi.waitFor(() => expect(host.snapshot).toHaveBeenCalled());
  host.acp.close();
  release();
  expect((await running).at(-1)?.type).toBe(EventType.RUN_ERROR);
  expect((await host.run('three')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  await expectPrompts('one', 'three');
});

it('joins a pending start during hydration without nesting runs or displaying a draft', async () => {
  await host.run('first');
  const release = pauseSnapshot();
  const running = host.run('second');
  await vi.waitFor(() => expect(host.snapshot).toHaveBeenCalled());
  const live: BaseEvent[] = [];
  const connection = host.runner
    .connect({ threadId: host.threadId, headers: { 'x-pi-kit-hydrate': '1' } })
    .subscribe((e) => live.push(e));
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
  writeFileSync(join(host.cwd, 'no-load'), '');
  await host.run('one');
  const release = pauseSnapshot();
  const running = host.run('two');
  await vi.waitFor(() => expect(host.snapshot).toHaveBeenCalled());
  try {
    expect(await host.runner.stop({ threadId: host.threadId } as never)).toBe(true);
    expect((await host.run('three')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
  } finally {
    release();
  }
  expect((await running).at(-1)).toMatchObject({ result: { aborted: true } });
  expect((await host.threads.open(host.threadId)).historyOnly).toBe(false);
  expect(
    host
      .wire()
      .filter(({ method }) => method === 'initialize')
      .map(({ params }) => params.protocolVersion),
  ).toEqual([2, 1]);
  await expectPrompts('one', 'three');
});
