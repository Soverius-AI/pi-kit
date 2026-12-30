import '../app/telemetry-off';
import { type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { defer, firstValueFrom, from, switchMap, toArray } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as loader from '../pi/load-pi';
import { acpHarness, type EngineHost, piHarness, setupEngineHost } from './testing/engine-host.testing';

vi.mock('node:child_process', async (original) =>
  (await import('./testing/acp-process.testing')).spawnFixtureAgent(original),
);

/**
 * A Pi branch is held to its thread, its engine and the turn it names, and a move along the tree to the same revision.
 * `piKitBranchFrom` is what the remote connector sends to edit a turn. It has no revision of its own.
 */
describe('a branch on a Pi thread', () => {
  let host: EngineHost;
  let turn: { id: string; endId: string };
  const prompted = vi.fn();

  /** Like `PiAgent`, asks the host right before the prompt leaves. */
  const run = vi.fn(({ threadId, runId }: RunAgentInput) =>
    defer(() => host.runner.beforePrompt(threadId)).pipe(
      switchMap(() => {
        prompted();
        return from([
          { type: EventType.RUN_STARTED, threadId, runId },
          { type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: 'success' } },
        ] as BaseEvent[]);
      }),
    ),
  );

  const submit = (forwardedProps: object, extra: Partial<RunAgentInput> = {}) => {
    const request = host.request('change', { ...extra, forwardedProps });
    request.agent = { run } as never;
    return firstValueFrom(host.runner.run(request).pipe(toArray()));
  };

  /** An entry is appended and the leaf follows, as when the host records a model or another client prompts. */
  const moveLeaf = async () => {
    const { sessionPath } = (await host.rows.get(host.threadId))!;
    const { SessionManager } = await loader.loadPi();
    SessionManager.open(sessionPath!).appendMessage({ role: 'user', content: 'later', timestamp: Date.now() });
  };

  /** The stand-in Pi has no session to move. This records where the host asks it to go. */
  const navigation = () => {
    const navigate = vi.fn(async () => ({ cancelled: false, leafId: null }));
    Object.assign(host.pi, { isStreaming: () => false, navigate });
    vi.spyOn(host.threads, 'openSession').mockResolvedValue({} as never);
    return navigate;
  };

  beforeEach(async () => {
    host = await setupEngineHost();
    run.mockClear();
    prompted.mockClear();
    vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
    await host.run('A');
    await host.threads.patch(host.threadId, { harness: piHarness });
    const { rows } = await host.tree.tree(host.threadId);
    turn = rows.find((row) => row.preview === 'A') as typeof turn;
  });

  it('reports an unsupported Pi after-cut as a conflict', async () => {
    const { revision } = await host.tree.tree(host.threadId);
    const piKitBranch = { turnId: turn.id, cut: 'after', expectedRevision: revision };
    await expect(submit({ piKitBranch })).rejects.toMatchObject({ status: 409 });
  });

  it('reaches Pi with the turn it names', async () => {
    const events = await submit({ piKitBranchFrom: turn.id });
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, outcome: { type: 'success' } });
    expect(run.mock.calls[0][0].forwardedProps).toEqual({ piKitBranchFrom: turn.id });
    expect(prompted).toHaveBeenCalledOnce();
  });

  it('waits for background agents like a structured branch', async () => {
    vi.spyOn(host.rows, 'hasActiveAgents').mockResolvedValue(true);
    await expect(submit({ piKitBranchFrom: turn.id })).rejects.toMatchObject({ status: 409 });
    expect(run).not.toHaveBeenCalled();
  });

  it('still reaches Pi when the leaf moves between admission and the prompt', async () => {
    host.snapshot.mockImplementationOnce(async () => {
      await moveLeaf();
      return undefined;
    });
    const events = await submit({ piKitBranchFrom: turn.id });
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, outcome: { type: 'success' } });
    expect(prompted).toHaveBeenCalledOnce();
  });

  it('keeps the revision of a tree across a later prompt, and branches from a turn read before it', async () => {
    const { revision } = await host.tree.tree(host.threadId);
    await moveLeaf();
    const later = await host.tree.tree(host.threadId);
    expect(later.rows.some((row) => row.preview === 'later')).toBe(true);
    expect(later.revision).toBe(revision);
    const events = await submit({ piKitBranch: { turnId: turn.id, cut: 'before', expectedRevision: revision } });
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, outcome: { type: 'success' } });
    expect(run.mock.calls[0][0].forwardedProps).toMatchObject({ piKitBranchFrom: turn.id });
    expect(prompted).toHaveBeenCalledOnce();
  });

  it('moves along a tree that was read before a later prompt', async () => {
    const navigate = navigation();
    const { revision } = await host.tree.tree(host.threadId);
    await moveLeaf();
    await host.tree.navigate(host.threadId, turn.id, { expectedRevision: revision });
    expect(navigate).toHaveBeenCalledWith(host.threadId, turn.id, { expectedRevision: revision });
  });

  it('refuses a branch or a move read before the engine changed, or at a revision the host never issued', async () => {
    const { revision } = await host.tree.tree(host.threadId);
    await host.threads.patch(host.threadId, { harness: acpHarness });
    await host.threads.patch(host.threadId, { harness: piHarness });
    expect((await host.tree.tree(host.threadId)).revision).not.toBe(revision);
    const navigate = navigation();
    for (const expectedRevision of [revision, 'r1', '[]']) {
      await expect(submit({ piKitBranch: { turnId: turn.id, cut: 'before', expectedRevision } })).rejects.toThrow(
        /conversation changed/,
      );
      await expect(host.tree.navigate(host.threadId, turn.id, { expectedRevision })).rejects.toThrow(
        /conversation changed/,
      );
    }
    expect(run).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  }, 20000);

  it('refuses targets that are not a user turn of the thread', async () => {
    expect(turn.endId).not.toBe(turn.id);
    for (const piKitBranchFrom of [turn.endId, 'missing', 'not an id', '', null, 7])
      await expect(submit({ piKitBranchFrom })).rejects.toMatchObject({ status: 409 });
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses input that also asks for something else', async () => {
    const { revision } = await host.tree.tree(host.threadId);
    const piKitBranch = { turnId: turn.id, cut: 'before', expectedRevision: revision };
    for (const other of [{ piKitBranch }, { streamingBehavior: 'steer' }, { followTurn: true }])
      await expect(submit({ piKitBranchFrom: turn.id, ...other })).rejects.toMatchObject({ status: 409 });
    const resume = [{ interruptId: 'd1', status: 'cancelled' as const }];
    await expect(submit({ piKitBranchFrom: turn.id }, { resume })).rejects.toMatchObject({ status: 409 });
    expect(run).not.toHaveBeenCalled();
  });
});
