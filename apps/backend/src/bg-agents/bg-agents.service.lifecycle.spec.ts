import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { describe, expect, it, vi } from 'vitest';
import { deferred } from '../testing';
import { ThreadsRepository } from '../db/threads.repository';
import { EventLogRepository } from '../db/event-log.repository';
import { MetaRepository } from '../db/meta.repository';
import { ThreadsService } from '../threads/threads.service';
import type { BgAgentRow } from './bg-agents.repository';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import {
  agents,
  database,
  delivered,
  dir,
  faux,
  pendingDeliveries,
  project,
  refuseDeliveries,
  service,
  until,
  useBgAgentsService,
} from './bg-agents.service.testing';

useBgAgentsService();

describe('BgAgentsService with the thread lifecycle', () => {
  /** A real ThreadsService on this spec's database, wired to the service the way BgAgentsModule wires them. */
  const lifecycle = (sessions: Record<string, unknown> = {}) => {
    // These refusal tests exercise removal of an existing parent session.
    writeFileSync(join(dir, 't1.jsonl'), JSON.stringify({ type: 'session', id: 't1' }) + '\n');
    const rows = new ThreadsRepository(database);
    const events = new EventLogRepository(database);
    const threads = new ThreadsService(
      rows,
      events,
      new MetaRepository(database),
      { dispose: () => undefined, trashSession: () => undefined, isBusy: () => true, ...sessions } as never,
      { gone: () => undefined, listChanged: () => undefined, touch: async () => undefined } as never,
      {} as never,
      {} as never,
      { defaultCwd: project } as never,
      ThreadProtectionTesting.bypass(),
    );
    const host = (service as unknown as { threads: Record<string, unknown> }).threads;
    Object.assign(host, {
      withAdmission: threads.withAgentAdmission.bind(threads),
      withDelivery: threads.withAgentDelivery.bind(threads),
    });
    threads.onDeleting((id) => service.stopThread(id));
    threads.onDeleted((id) => service.deleteThread(id));
    return { rows, events, threads, host };
  };

  async function isolatedChild(trashSession: () => void = () => undefined) {
    const { rows, threads, host, events } = lifecycle({ trashSession });
    const discard = vi.fn(async () => undefined);
    Object.assign(host, {
      isolate: async () => ({ path: dir, branch: 'agent-asker', projectCwd: dir, base: 'main' }),
      discard,
    });
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Go on?', kind: 'user' })], { stopReason: 'toolUse' }),
    ]);
    await service.open(models);
    const row = await service.spawn({
      threadId: 't1',
      name: 'asker',
      role: 'worker',
      brief: 'Ask.',
      permission: 'isolated',
      model,
    });
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the user question');
    return { rows, threads, row, discard, log: events };
  }

  it('stops the children of a thread whose deletion fails and keeps their rows, transcripts and worktrees until it succeeds', async () => {
    const trash = vi.fn<() => void>().mockImplementationOnce(busy);
    const { rows, threads, row, discard, log } = await isolatedChild(trash);
    await until(async () => (await log.count(row.id)) > 0, 'the transcript');

    await expect(threads.remove('t1')).rejects.toThrow('The session file is busy.');
    expect(await rows.get('t1')).toBeDefined();
    expect(await service.get(row.id)).toMatchObject({ status: 'stopped' });
    expect(await log.count(row.id)).toBeGreaterThan(0);
    expect(discard).not.toHaveBeenCalled();

    await threads.remove('t1');
    await until(async () => (await service.list('t1')).length === 0, 'the children gone with the deleted thread');
    expect(await log.count(row.id)).toBe(0);
    expect(discard).toHaveBeenCalledWith(expect.objectContaining({ path: dir, branch: 'agent-asker' }));
  }, 20_000);

  const remove = (threads: ThreadsService) =>
    threads.remove('t1').then(
      () => null,
      (error: Error) => error.message,
    );
  async function startChild(child: ReturnType<typeof heldChild>) {
    await service.open(child.models);
    delivered.length = 0;
    const row = await service.spawn({
      threadId: 't1',
      name: 'tester',
      role: 'worker',
      brief: 'Work.',
      model: child.model,
    });
    await child.generating;
    return row;
  }

  // Let the child finish while the run check still precedes the deletion claim.
  async function duringCheck(threads: ThreadsService, events: EventLogRepository, work: () => Promise<void>) {
    await events.beginRun('t1', 'real-run');
    const checking = deferred();
    const resume = deferred();
    const lastRun = events.lastRun.bind(events);
    vi.spyOn(events, 'lastRun').mockImplementationOnce(async (id) => {
      checking.resolve();
      await resume.promise;
      return lastRun(id);
    });
    const refused = remove(threads);
    await checking.promise;
    try {
      await work();
    } finally {
      resume.resolve();
    }
    expect(await refused).toContain('Stop the run');
    await events.endRun('real-run', 'finished');
  }

  /** A faux model whose first answer waits for `held`, so the child acts at a chosen point of the parent's deletion. */
  const heldChild = (
    first: ReturnType<typeof fauxAssistantMessage>,
    ...rest: ReturnType<typeof fauxAssistantMessage>[]
  ) => {
    const generating = deferred();
    const held = deferred();
    return {
      generating: generating.promise,
      release: held.resolve,
      ...faux([
        async () => {
          generating.resolve();
          await held.promise;
          return first;
        },
        ...rest,
      ]),
    };
  };

  // The stop runs after the SQLite deletion claim. Hold it until the test finishes its work.
  async function duringClaim(threads: ThreadsService, work: () => Promise<void>, failure?: string) {
    const entered = deferred();
    const proceed = deferred();
    const stopThread = service.stopThread.bind(service);
    vi.spyOn(service, 'stopThread').mockImplementationOnce(async (id) => {
      entered.resolve();
      await proceed.promise;
      if (failure) throw new Error(failure);
      await stopThread(id);
    });
    const result = remove(threads);
    await entered.promise;
    try {
      await work();
    } finally {
      proceed.resolve();
    }
    return result;
  }

  it.each(['run check', 'failed stop'])(
    'reports completion during a refused deletion (%s) and leaves engine changes open',
    async (phase) => {
      const { rows, events, threads } = lifecycle();
      threads.useEngineGate(async (_id, work) => work());
      const child = heldChild(fauxAssistantMessage('Done.'));
      const row = await startChild(child);
      const finish = async () => {
        child.release();
        expect(await service.wait(row.id)).toBe('done');
      };
      if (phase === 'run check') {
        await duringCheck(threads, events, finish);
      } else {
        const refusal = await duringClaim(
          threads,
          async () => {
            await finish();
            expect(delivered).toEqual([]);
          },
          'Reading the children failed.',
        );
        expect(refusal).toContain('Reading the children failed.');
      }
      expect(await service.get(row.id)).toMatchObject({ status: 'done' });
      expect(delivered).toEqual([
        expect.objectContaining({ threadId: 't1', content: 'Agent "tester" ended without a report.' }),
      ]);
      expect(await rows.get('t1')).toBeDefined();
      expect(await rows.hasActiveAgents('t1')).toBe(false);
      const switched = await threads.patch('t1', { harness: { kind: 'acp', agentId: 'codex' } }).then(
        () => null,
        (error: Error) => error.message,
      );
      expect(switched ?? '').not.toContain('background agents');
    },
    20_000,
  );

  const busy = (): void => {
    throw new Error('The session file is busy.');
  };

  it.each(['report', 'ask'] as const)(
    'hands an explicit %s to a parent whose deletion is still checking, and that deletion waits for it',
    async (tool) => {
      const { rows, events, threads, host } = lifecycle();
      const deliver = host['deliver'] as (threadId: string, message: unknown) => Promise<void>;
      const marks: (string | null)[] = [];
      host['deliver'] = async (threadId: string, message: unknown) => {
        marks.push((await rows.get(threadId))?.deleting ?? null);
        await deliver(threadId, message);
      };
      const call =
        tool === 'report'
          ? fauxToolCall('report', { text: 'Tests pass.' })
          : fauxToolCall('ask', { question: 'Which runner?', kind: 'main' });
      const child = heldChild(fauxAssistantMessage([call], { stopReason: 'toolUse' }), fauxAssistantMessage('Done.'));
      const row = await startChild(child);
      await duringCheck(threads, events, async () => {
        child.release();
        await until(() => delivered.length > 0, 'the explicit delivery', 5_000);
      });
      expect(marks).toEqual([null]); // before any deletion claim
      if (tool === 'report') {
        expect(delivered[0].content).toBe('Report from agent "tester": Tests pass.');
        await until(async () => (await service.get(row.id))?.status === 'done', 'the child to finish');
        expect(await service.get(row.id)).toMatchObject({ report: 'Tests pass.' });
      } else {
        expect(delivered[0].content).toContain('Which runner?');
        const { questionId } = delivered[0].details as { questionId: string };
        // The tool running again (a restart) does not ask twice.
        await (service as unknown as { questions: { asked(id: string, q: string): Promise<void> } }).questions.asked(
          row.id,
          questionId,
        );
        expect((await service.get(row.id))?.status).toBe('active');
      }
      expect(delivered).toHaveLength(1);
    },
    20_000,
  );

  /** A child that reports and finishes while the parent's deletion holds its claim; the deletion then goes on. The parent refuses `refusals` handoffs. */
  const reportDuringClaim = async (trashSession: () => void, refusals = 0) => {
    const { rows, threads } = lifecycle({ trashSession });
    refuseDeliveries(refusals);
    const child = heldChild(
      fauxAssistantMessage([fauxToolCall('report', { text: 'Tests pass.' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Done.'),
    );
    const row = await startChild(child);
    const refused = await duringClaim(threads, async () => {
      const parent = await rows.get('t1').finally(child.release);
      expect(parent?.deleting).toBe('delete');
      // The report is kept and the completion recorded without waiting for the deletion.
      await until(async () => (await service.get(row.id))?.status === 'done', 'the child to finish during the claim');
      expect(await service.get(row.id)).toMatchObject({ report: 'Tests pass.' });
      expect(delivered).toEqual([]);
    });
    return { rows, row, refused };
  };

  it.each([0, 1])(
    'delivers the report once after refused deletion with %i failed handoffs',
    async (failures) => {
      const { rows, row, refused } = await reportDuringClaim(busy, failures);
      expect(refused).toContain('busy');
      if (failures) {
        expect(delivered).toEqual([]);
        expect(await pendingDeliveries()).toBe(1);
        await service.retryDeliveries();
        await service.retryDeliveries();
      }
      expect(await pendingDeliveries()).toBe(0);
      expect(delivered).toEqual([
        expect.objectContaining({ threadId: 't1', content: 'Report from agent "tester": Tests pass.' }),
      ]);
      expect(await service.get(row.id)).toMatchObject({ status: 'done', report: 'Tests pass.' });
      expect(await rows.hasActiveAgents('t1')).toBe(false);
    },
    20_000,
  );

  it('drops a report kept during the deletion claim once the deletion commits', async () => {
    const { rows, row, refused } = await reportDuringClaim(() => undefined);
    expect(refused).toBeNull();
    expect(await rows.get('t1')).toBeUndefined();
    await until(async () => !(await service.get(row.id)), 'the child gone with the deleted thread');
    expect(await pendingDeliveries()).toBe(0);
    await service.retryDeliveries();
    expect(delivered).toEqual([]);
  }, 20_000);

  it('keeps the receipt of a user answer given during the deletion claim and tells the surviving parent once', async () => {
    const { threads } = lifecycle();
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Please choose', kind: 'user' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('Done.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'worker', brief: 'Work.', model });
    await until(async () => (await service.userQuestions('t1')).length > 0, 'the question for the user');
    const [question] = await service.userQuestions('t1');
    const deletion = await duringClaim(
      threads,
      async () => {
        expect(await service.answerInterrupt(question.id, { value: 'yes' })).toBe(true);
        expect(delivered).toEqual([]);
      },
      'Reading the children failed.',
    );
    expect(deletion).toContain('Reading the children failed.');
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    await until(() => delivered.length === 2, 'the receipt and the end of the run');
    await service.retryDeliveries();
    const refs = delivered.map((message) => (message.details as { ref: string }).ref);
    expect(refs.filter((ref) => ref.endsWith('/answer'))).toHaveLength(1);
    expect(delivered).toContainEqual(
      expect.objectContaining({ content: 'The user answered agent "tester"\'s question "Please choose": yes' }),
    );
  }, 20_000);

  it('does not deliver a question kept during the deletion claim once the deletion stopped its agent', async () => {
    const { threads } = lifecycle({ trashSession: busy });
    const child = heldChild(
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Which runner?', kind: 'main' })], {
        stopReason: 'toolUse',
      }),
    );
    const row = await startChild(child);
    const result = await duringClaim(threads, async () => {
      child.release();
      await until(
        async () => service.toAgent((await service.get(row.id)) as BgAgentRow).question !== null,
        'the question during the claim',
      );
    });
    expect(result).toContain('busy');
    expect(await service.get(row.id)).toMatchObject({ status: 'stopped' });
    expect(delivered).toEqual([]);
  }, 20_000);

  it('keeps an isolated child whose worktree removal failed for the cleanup retry, and removes both on retry', async () => {
    const { rows, threads, row, discard } = await isolatedChild();
    discard.mockRejectedValueOnce(new Error('The workspace is busy.'));

    await threads.remove('t1');
    expect(await rows.get('t1')).toBeUndefined();
    expect((await rows.pendingCleanups()).map((cleanup) => cleanup.id)).toContain('t1');
    expect(discard).toHaveBeenCalledOnce();
    expect(await service.get(row.id)).toMatchObject({ status: 'stopped' });

    await service.deleteThread('t1'); // what the cleanup retry runs
    expect(await service.get(row.id)).toBeUndefined();
    expect(discard).toHaveBeenCalledTimes(2);
    expect(discard).toHaveBeenLastCalledWith(expect.objectContaining({ path: dir, branch: 'agent-asker' }));
  }, 20_000);

  it('keeps an isolated child while its worktree cannot be read, and deletes the other children without the store', async () => {
    const insert = (id: string, permission: 'read-only' | 'isolated') =>
      agents.insert(
        {
          id,
          threadId: 't2',
          name: `agent-${id}`,
          role: 'worker',
          model: null,
          permission,
          brief: 'Work.',
          submissionId: null,
          status: 'done',
          createdAt: Date.now(),
        },
        0,
      );
    await insert('81', 'read-only');
    await insert('82', 'isolated');
    // The store is not open: nothing says where the isolated child's worktree is.
    await expect(service.deleteThread('t2')).rejects.toThrow('store is unavailable');
    expect(await service.get('81')).toBeUndefined();
    expect(await service.get('82')).toBeDefined();
    // Open, but the record is unreadable (no conversation of that id): it stays too.
    await service.open(faux([]).models);
    await expect(service.deleteThread('t2')).rejects.toThrow();
    expect(await service.get('82')).toBeDefined();
  }, 20_000);
});
