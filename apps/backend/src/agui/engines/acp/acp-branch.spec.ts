import '../../../app/telemetry-off';
import { ConflictException } from '@nestjs/common';
import { concat, of } from 'rxjs';
import { withInput } from '../../run-input';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunPolicyScope } from '../../../pi/run-policy';
import { barrier, type EngineHost, messages, setupEngineHost } from '../../testing/engine-host.testing';
import { branchCommit } from '../../branch';
import type { EngineContext, PortableBranch } from '../engine-registry';
import { AcpActivityView } from './acp-activity';

vi.mock('node:child_process', async (original) =>
  (await import('../../testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
});

const useVersion = (version: number) => {
  if (version === 2) writeFileSync(join(host.cwd, 'v2'), '');
};

const prompts = () =>
  host
    .wire()
    .filter(({ method }) => method === 'session/prompt')
    .map(({ params }) => ({ sessionId: params.sessionId as string, text: params.prompt[0].text as string }));

const pendingBranch = () => ({ kind: 'portable' as const, history: [], ...branchCommit() });

describe('candidate session', () => {
  /** Run a branch without the runner, so the test decides when the host's commit succeeds or fails. */
  function start(text: string, branch: PortableBranch, beforePrompt = async () => true) {
    const { input, agent } = host.request(text);
    const run = host.acp.prepare({ input, agent, branch, beforePrompt });
    const events: BaseEvent[] = [];
    const done = new Promise<void>((resolve, reject) => {
      run.agent.run(input).subscribe({ next: (event) => events.push(event), complete: resolve, error: reject });
    });
    return { run, events, done, started: () => vi.waitFor(() => expect(events).toHaveLength(1)) };
  }

  it.each([1, 2])('sends first and holds output until the branch is saved on ACP v%i', async (version) => {
    useVersion(version);
    await host.run('one');
    const bind = vi.spyOn(host.rows, 'bindAcpSession').mockResolvedValue();
    const updates = vi.spyOn(AcpActivityView.prototype, 'update');
    const kinds = () => updates.mock.calls.map(([, update]) => (update as { sessionUpdate?: string }).sessionUpdate);
    const branch = pendingBranch();
    const { events, done, started } = start('edited', branch);
    await started();
    expect(events[0]).toMatchObject({ type: EventType.RUN_STARTED, input: expect.anything() });
    // The agent answers the prompt while the host still saves the branch.
    await vi.waitFor(() => expect(kinds()).toContain('agent_message_chunk'));
    expect(prompts().map(({ text }) => text)).toEqual(['one', 'edited']);
    expect(events).toHaveLength(1);
    expect(host.acp.state(host.threadId).running).toBe(true);
    expect(bind).not.toHaveBeenCalled();

    branch.resolve();
    await done;
    expect(JSON.stringify(events)).toContain('answer ');
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, outcome: { type: 'success' } });
    const [first, edited] = prompts();
    expect(edited.text).toBe('edited');
    expect(edited.sessionId).not.toBe(first.sessionId);
    expect(bind).toHaveBeenCalledExactlyOnceWith(host.threadId, 'antigravity', edited.sessionId);
    expect(host.acp.state(host.threadId).running).toBe(false);
  });

  it.each([1, 2])('keeps the previous session when saving the branch fails on ACP v%i', async (version) => {
    useVersion(version);
    await host.run('one');
    const branch = pendingBranch();
    const { events, done, started } = start('edited', branch);
    await started();
    branch.reject(new Error('The branch could not be saved.'));
    await done;
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, message: expect.stringMatching(/saved/) });
    await host.run('two');
    expect(prompts().at(-1)).toEqual({ sessionId: prompts()[0].sessionId, text: 'two' });
  });

  it('keeps the previous session when ACP v2 rejects the prompt', async () => {
    useVersion(2);
    await host.run('one');
    const { events, done } = start('reject', pendingBranch());
    await done;
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(events[0]).not.toHaveProperty('input');
    await host.run('two');
    expect(prompts().at(-1)).toEqual({ sessionId: prompts()[0].sessionId, text: 'two' });
  });

  it('stops during preflight without opening a candidate or closing the previous session', async () => {
    await host.run('one');
    const snapshot = barrier();
    const waiting = vi.fn(() => snapshot.promise.then(() => true));
    const { run, events, done } = start('edited', pendingBranch(), waiting);
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
    await run.stop();
    snapshot.resolve();
    await done;
    expect(events.at(-1)).toMatchObject({ result: { aborted: true } });
    await host.run('two');
    expect(host.wire().filter(({ method }) => method === 'session/new')).toHaveLength(1);
    expect(prompts().map(({ text }) => text)).toEqual(['one', 'two']);
  });

  it.each([1, 2])('cancels the sent prompt when stopped during publication on ACP v%i', async (version) => {
    useVersion(version);
    await host.run('one');
    const branch = pendingBranch();
    const { run, events, done, started } = start('block', branch);
    await started();
    const stopping = run.stop();
    branch.resolve();
    await Promise.all([stopping, done]);
    expect(events.at(-1)).toMatchObject({ result: { aborted: true } });
    // The agent already had the prompt. It is cancelled there and never sent again.
    expect(prompts().map(({ text }) => text)).toEqual(['one', 'block']);
    expect(host.wire().filter(({ method }) => method === 'session/cancel')).toHaveLength(1);
    expect(host.acp.state(host.threadId).running).toBeFalsy();
  });

  it.each([1, 2])('keeps the previous session when a stopped branch is not saved on ACP v%i', async (version) => {
    useVersion(version);
    await host.run('one');
    const branch = pendingBranch();
    const { run, events, done, started } = start('block', branch);
    await started();
    const stopping = run.stop();
    branch.reject(new Error('The run was stopped.'));
    await Promise.all([stopping, done]);
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, result: { aborted: true } });
    expect(host.acp.state(host.threadId).running).toBeFalsy();
    await host.run('two');
    expect(prompts().at(-1)).toEqual({ sessionId: prompts()[0].sessionId, text: 'two' });
    expect(host.wire().some(({ method }) => method === 'session/load' || method === 'session/resume')).toBe(false);
  });

  it('ends a branch whose save never settles when the thread is released', async () => {
    await host.run('one');
    const { events, done, started } = start('edited', pendingBranch());
    await started();
    host.acp.release(host.threadId);
    await done;
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(host.acp.state(host.threadId).running).toBeFalsy();
  });

  it('carries the settings of the previous session into the candidate', async () => {
    await host.run('one', { forwardedProps: { harnessOptions: { model: 'provider/second' } } });
    vi.spyOn(host.rows, 'bindAcpSession').mockResolvedValue();
    const branch = pendingBranch();
    const { done, started } = start('edited', branch);
    await started();
    branch.resolve();
    await done;
    const [first, edited] = prompts();
    expect(
      host
        .wire()
        .filter(({ method }) => method === 'session/set_config_option')
        .map(({ params }) => params),
    ).toEqual(
      [first, edited].map(({ sessionId }) =>
        expect.objectContaining({ sessionId, configId: 'model', value: 'provider/second' }),
      ),
    );
  });

  it('rejects relayed and unplanned branches', () => {
    const prepare = (forwardedProps: RunAgentInput['forwardedProps'], branch?: PortableBranch) => {
      const { input, agent } = host.request('edited', { forwardedProps });
      return host.acp.prepare({ input, agent, branch, beforePrompt: async () => true });
    };
    const piKitBranch = { turnId: 'turn', cut: 'before', expectedRevision: 'revision' };
    expect(() => prepare({ piKitBranch })).toThrow(/cannot branch/);
    expect(() => RunPolicyScope.relayed.run(true, () => prepare({ piKitBranch }, pendingBranch()))).toThrow(
      /local host/,
    );
  });
});

describe('through the host', () => {
  async function branchFrom(
    index: number,
    cut: 'before' | 'after',
    text: string,
    harnessOptions?: Record<string, string>,
  ) {
    const turn = messages(await host.replay()).filter((message) => message.role === 'user')[index];
    const { revision } = await host.tree.tree(host.threadId);
    const forwardedProps = { piKitBranch: { turnId: turn.id, cut, expectedRevision: revision }, harnessOptions };
    return { forwardedProps, events: await host.run(text, { forwardedProps }) };
  }

  /** Simulate a provider that acknowledges the prompt and waits for publication before finishing. */
  function acknowledge({ agent, branch, input }: EngineContext) {
    const committed = branch?.committed;
    if (!committed) throw new Error('Missing publication contract');
    const { threadId, runId } = input;
    const start = withInput({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent, input);
    const finish = { type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: 'success' } } as BaseEvent;
    agent.run = () =>
      concat(
        of(start),
        committed.then(() => finish),
      );
    return { agent, stop: async () => undefined };
  }

  it('resolves a complete prefix before preparing a provider and commits an exact native override once', async () => {
    await host.run('A');
    await host.run('B');
    const nativeBranch = vi.fn(({ cut, turnId }: { cut: string; turnId: string }) =>
      cut === 'before' ? { kind: 'native', targetId: 'native-' + turnId } : undefined,
    );
    Object.assign(host.acp, { nativeBranch });
    const published = vi.spyOn(host.rows, 'publishPath');
    const prepare = vi.spyOn(host.acp, 'prepare').mockImplementation(acknowledge);
    await branchFrom(0, 'after', 'D');
    const before = (await host.threads.transcript(host.threadId)).find((m) => m.role === 'user' && m.content === 'D')!;
    await branchFrom(1, 'before', 'E');
    expect(prepare.mock.calls.map(([context]) => context.branch)).toMatchObject([
      {
        kind: 'portable',
        history: [
          { role: 'user', text: 'A' },
          { role: 'assistant', text: 'answer A' },
        ],
      },
      { kind: 'native', targetId: 'native-' + before.id },
    ]);
    expect(nativeBranch).toHaveBeenLastCalledWith({ threadId: host.threadId, turnId: before.id, cut: 'before' });
    expect(await host.turnTexts()).toEqual(['A', 'E']);
    nativeBranch.mockImplementationOnce(() => {
      throw new ConflictException('cancelled');
    });
    await expect(branchFrom(1, 'before', 'F')).rejects.toThrow('cancelled');
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(published).toHaveBeenCalledTimes(2);
    expect(await host.turnTexts()).toEqual(['A', 'E']);
  });

  it.each([1, 2])('saves the path together with the prompt the agent already has on ACP v%i', async (version) => {
    useVersion(version);
    await host.run('one');
    await host.run('two');
    const stored = async () => (await host.log.read(host.threadId)).map(({ event }) => event);
    const texts = (from: BaseEvent[]) =>
      messages(from)
        .filter((m) => m.role === 'user')
        .map((m) => m.content);
    let before: unknown[] = [];
    let committed: BaseEvent[] = [];
    const publish = host.rows.publishPath.bind(host.rows);
    vi.spyOn(host.rows, 'publishPath').mockImplementationOnce(async (...args) => {
      // The prompt does not wait for the save, and nothing of it is durable or visible before the save.
      await vi.waitFor(() => expect(prompts().at(-1)?.text).toMatch(/edited$/));
      before = texts(await stored());
      const result = await publish(...args);
      committed = await stored();
      return result;
    });
    const { events } = await branchFrom(1, 'before', 'edited');
    expect(before).toEqual(['one', 'two']);
    expect(texts(committed)).toEqual(['one', 'edited']);
    // The fixture answers with the prompt it received, which starts with the prefix.
    const answer = 'answer Prior conversation';
    expect(JSON.stringify(committed)).not.toContain(answer);
    expect(JSON.stringify(await stored())).toContain(answer);
    expect(events.filter((event) => event.metadata?.['piKitAccepted'])).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, outcome: { type: 'success' } });
    expect(await host.turnTexts()).toEqual(['one', 'edited']);
  });

  it('rejects the publication receipt when v2 refuses a prompt', async () => {
    useVersion(2);
    await host.run('one');
    const prepare = vi.spyOn(host.acp, 'prepare');
    const { events } = await branchFrom(0, 'before', 'reject');
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    await expect(prepare.mock.calls[0][0].branch?.committed).rejects.toThrow();
    expect(await host.turnTexts()).toEqual(['one']);
  });

  it('rejects a provider start acknowledging another prompt', async () => {
    await host.run('one');
    const publish = vi.spyOn(host.rows, 'publishPath');
    vi.spyOn(host.acp, 'prepare').mockImplementation((context) =>
      acknowledge({
        ...context,
        input: { ...context.input, messages: [{ role: 'user', id: 'other', content: 'different' }] },
      }),
    );
    const { events } = await branchFrom(0, 'before', 'edit');
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(publish).not.toHaveBeenCalled();
    expect(await host.turnTexts()).toEqual(['one']);
  });

  it.each([1, 2])('reports a stale binding as a conflict and discards the new session on ACP v%i', async (version) => {
    useVersion(version);
    await host.run('one');
    const before = prompts()[0];
    vi.spyOn(host.rows, 'publishPath').mockRejectedValueOnce(new ConflictException('refresh first'));
    const { events } = await branchFrom(0, 'before', 'edited');
    expect(events[0].type).toBe(EventType.RUN_STARTED);
    expect(events[0]).not.toHaveProperty('input');
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_ERROR, code: 'conflict', message: 'refresh first' });
    expect(JSON.stringify(events)).not.toContain('answer edited');
    expect(await host.turnTexts()).toEqual(['one']);
    await vi.waitFor(() => expect(host.acp.state(host.threadId).running).toBeFalsy());
    await host.run('next');
    // The session opened for the branch is gone. The thread continues in its original one.
    expect(host.wire().filter(({ method }) => method === 'session/new')).toHaveLength(2);
    expect(prompts().at(-1)).toEqual({ ...before, text: 'next' });
  });

  it.each([1, 2])('edits a middle turn with only its prefix on ACP v%i', async (version) => {
    useVersion(version);
    for (const text of ['one', 'two', 'three']) await host.run(text);
    const { forwardedProps, events } = await branchFrom(1, 'before', 'edited');
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    const edited = prompts()[3];
    expect(edited.text).toContain('"answer one"');
    expect(edited.text).toMatch(/New user message\nedited$/);
    expect(edited.text).not.toMatch(/two|three/);
    expect(await host.turnTexts()).toEqual(['one', 'edited']);

    // The revision has moved on, so the same intent cannot run twice.
    await expect(host.run('again', { forwardedProps })).rejects.toThrow();
    expect(prompts()).toHaveLength(4);

    await host.run('next');
    expect(prompts()[4]).toEqual({ sessionId: edited.sessionId, text: 'next' });
    expect((await host.rows.get(host.threadId))?.acpSessionId).toBe(edited.sessionId);
  });

  it.each([1, 2])('edits the first turn with an empty prefix on ACP v%i', async (version) => {
    useVersion(version);
    await host.run('one');
    await host.run('two');
    await branchFrom(0, 'before', 'edited');
    expect(prompts().at(-1)?.text).toBe('edited');
    expect(await host.turnTexts()).toEqual(['edited']);
  });

  it.each([1, 2])('continues after the first turn on ACP v%i', async (version) => {
    useVersion(version);
    await host.run('one');
    await host.run('two');
    await branchFrom(0, 'after', 'instead');
    expect(prompts().at(-1)?.text).toContain('"answer one"');
    expect(prompts().at(-1)?.text).not.toContain('two');
    expect(await host.turnTexts()).toEqual(['one', 'instead']);
  });

  it('answers an approval in the branch session without cutting again', async () => {
    await host.run('one');
    await branchFrom(0, 'before', 'ask');
    const dialog = (await host.threads.open(host.threadId)).state.dialog!;
    const events = await host.run('', {
      resume: [{ interruptId: dialog.id, status: 'resolved', payload: { value: dialog.options![0] } }],
    });
    expect(events.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED, outcome: { type: 'success' } });
    expect(prompts().map(({ text }) => text)).toEqual(['one', 'ask']);
    expect(await host.turnTexts()).toEqual(['ask']);
    await vi.waitFor(async () =>
      expect((await host.rows.get(host.threadId))?.acpSessionId).toBe(prompts()[1].sessionId),
    );
  });

  it('cancels a pending approval of a branch and leaves the thread usable', async () => {
    await host.run('one');
    await branchFrom(0, 'before', 'ask');
    expect(await host.runner.stop({ threadId: host.threadId } as never)).toBe(true);
    expect(host.acp.state(host.threadId).dialogs).toEqual([]);
    expect((await host.run('next')).at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(await host.turnTexts()).toEqual(['ask', 'next']);
  });
});
