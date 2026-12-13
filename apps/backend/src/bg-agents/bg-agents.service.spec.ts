import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BaseEvent, EventType, verifyEvents } from '@ag-ui/client';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Operation } from 'fast-json-patch';
import { firstValueFrom, from, toArray } from 'rxjs';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { describe, expect, it, vi } from 'vitest';
import { isPlainDatabase } from '../db/database-file-guards';
import { EventLogRepository } from '../db/event-log.repository';
import type { BgAgentRow } from './bg-agents.repository';
import { DocsPatch } from './docs-patch';
import { LOCK_FILE, takeOwnerLock } from './durable-storage';
import {
  activityAfter,
  agents,
  database,
  delivered,
  dir,
  faux,
  make,
  openDatabase,
  project,
  runner,
  service,
  until,
  useBgAgentsService,
} from './bg-agents.service.testing';

useBgAgentsService();

describe('BgAgentsService', () => {
  it('keeps background agents available without a credential store', async () => {
    await service.close();
    await database.onApplicationShutdown();
    await openDatabase(join(project, 'plain')); // a data folder with a plaintext pi-kit.sqlite: no key
    make();
    const { models, model } = faux([fauxAssistantMessage('Completed without Keychain.')]);
    await service.open(models);
    expect(service.state().enabled).toBe(true);
    const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'worker', brief: 'Do the task.', model });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the plaintext agent to finish');
    expect((await service.list('t1')).map((agent) => agent.id)).toContain(row.id);
    await service.close();
    expect(readFileSync(join(dir, 'bg-agents.sqlite')).subarray(0, 16).toString('latin1')).toBe('SQLite format 3\0');
    await service.open(faux([]).models);
    expect(service.state().enabled).toBe(true);
    expect((await service.get(row.id))?.status).toBe('done');
    expect(await service.conversationOf(row.id)).toBeDefined();
  });

  it('preserves plaintext conversations across restarts', async () => {
    await service.close();
    await database.onApplicationShutdown();
    rmSync(dir, { recursive: true, force: true });
    await openDatabase();
    make();
    const { models, model } = faux([fauxAssistantMessage('Retain this conversation across protection changes.')]);
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'worker', brief: 'Work.', model });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    await service.close();
    expect(isPlainDatabase(join(dir, 'bg-agents.sqlite'))).toBe(true);
    await database.onApplicationShutdown();

    for (const restart of [0, 1]) {
      await openDatabase();
      make();
      await service.open(faux([]).models);
      expect(service.state().enabled).toBe(true);
      expect((await service.get(row.id))?.status).toBe('done');
      const view = await (await service.conversationOf(row.id))!.context(BACKGROUND_CONTEXT);
      expect(JSON.stringify(view.entries)).toContain('Retain this conversation across protection changes.');
      await service.close();
      expect(isPlainDatabase(join(dir, 'bg-agents.sqlite'))).toBe(true);
      if (restart === 0) await database.onApplicationShutdown();
    }
  });

  it('runs a read-only agent: its prompt names it, a write is blocked, a reading bash runs, the run ends done', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('bash', { command: 'cat README.md' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Reviewed.'),
    ]);
    await service.open(models);
    expect(service.state()).toEqual({ enabled: true });
    const row = await service.spawn({
      threadId: 't1',
      name: 'reviewer',
      role: 'reviewer',
      brief: 'Review the notes.',
      model,
    });
    expect(row).toMatchObject({ name: 'reviewer', permission: 'read-only', status: 'active', threadId: 't1' });
    expect((await service.list('t1')).map((a) => a.id)).toEqual([row.id]);
    // The write is the user's call: denied here.
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the block question');
    await service.answerInterrupt((await service.userQuestions('t1'))[0].id, { value: 'Deny' });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    expect(existsSync(join(dir, 'notes.md'))).toBe(false);
    const view = await (await service.conversationOf(row.id))!.context(BACKGROUND_CONTEXT);
    const system = view.entries.find((entry) => entry.kind === 'pi.system');
    expect(JSON.stringify(system?.model ?? system?.data ?? '')).toContain('pikit-agent: reviewer');
    const results = view.entries
      .filter((entry) => entry.kind === 'pi.tool-result')
      .map((entry) => entry.model?.[0] as { isError?: boolean; content?: { text?: string }[] });
    expect(results).toHaveLength(2);
    expect(results[0].isError).toBe(true);
    expect(results[0].content?.[0]?.text).toContain('read-only');
    expect(results[1].isError).toBeFalsy();
    expect(results[1].content?.[0]?.text).toContain('hello');
    expect(await service.get(row.id)).toMatchObject({ status: 'done', cleanup: null });
    expect((await service.get(row.id))?.finishedAt).toBeGreaterThan(0);
  });

  it('runs a model whose id has slashes of its own (provider/org/model)', async () => {
    const models = createModels();
    const provider = fauxProvider({ provider: 'router', models: [{ id: 'org/model-x' }] });
    models.setProvider(provider.provider);
    provider.setResponses([
      fauxAssistantMessage([fauxToolCall('report', { text: 'Ran on org/model-x.' })], { stopReason: 'toolUse' }),
    ]);
    await service.open(models);
    const row = await service.spawn({
      threadId: 't1',
      name: 'routed',
      role: 'tester',
      brief: 'Test.',
      model: 'router/org/model-x',
    });
    expect(await service.wait(row.id)).toBe('done');
    expect(await service.get(row.id)).toMatchObject({ model: 'router/org/model-x', report: 'Ran on org/model-x.' });
  });

  it('tells the work watcher before an agent gets work in the thread’s folder, and when it stops, each time it works', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('write', { path: 'made.md', content: 'x' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Done.'),
      fauxAssistantMessage('Again.'),
    ]);
    await service.open(models);
    const told: string[] = [];
    service.watchWork({
      started: async (_id, threadId, folder) =>
        void told.push(`started ${threadId}, made.md ${existsSync(join(folder, 'made.md')) ? 'there' : 'not there'}`),
      ended: () => void told.push('ended'),
    });
    const row = await service.spawn({
      threadId: 't1',
      name: 'writer',
      role: 'writer',
      brief: 'Write.',
      permission: 'edit',
      model,
    });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    await service.send(row.id, 'More.', 'followUp', 'more-1');
    await until(async () => told.length === 4, 'the second stretch of work to end');
    expect(told).toEqual(['started t1, made.md not there', 'ended', 'started t1, made.md there', 'ended']);
  });

  it('gives no more work to an agent deleted while the folder was snapshotted for it', async () => {
    const { models, model } = faux([fauxAssistantMessage('Done.'), fauxAssistantMessage('Never.')]);
    await service.open(models);
    let starts = 0;
    service.watchWork({
      started: async (id) => {
        if (++starts === 2) await service.deleteAgent(id);
      },
      ended: () => undefined,
    });
    const row = await service.spawn({
      threadId: 't1',
      name: 'gone',
      role: 'r',
      brief: 'Work.',
      permission: 'edit',
      model,
    });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    await expect(service.send(row.id, 'More.', 'followUp', 'more-1')).rejects.toThrow('stopped or deleted');
  });

  it('stop aborts a running command and leaves the agent in History as stopped', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('bash', { command: 'sleep 30' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Never.'),
    ]);
    await service.open(models);
    const row = await service.spawn({
      threadId: 't1',
      name: 'sleeper',
      role: 'tester',
      brief: 'Sleep.',
      permission: 'edit',
      model,
    });
    await until(async () => !!(await service.get(row.id))?.cleanup, 'the command to start');
    const started = Date.now();
    await service.stop(row.id);
    await (await service.conversationOf(row.id))!.waitForIdle(BACKGROUND_CONTEXT);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await service.get(row.id)).toMatchObject({ status: 'stopped' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(delivered.filter((message) => (message.details as { agentId: string }).agentId === row.id)).toEqual([]); // stopped on purpose: nothing to tell
  });

  it('carries what an agent does as its pi.agent_live activity: a snapshot after every messages snapshot, deltas that add up to its documents (without the streamed answer) and its tool timing, a replay that ends in them', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('bash', { command: 'cat README.md' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Read it.'),
    ]);
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'reader', role: 'docs', brief: 'Read.', model });
    const live: BaseEvent[] = [];
    const following = runner
      .connect({ threadId: row.id, agentId: 'pi-bg' } as never)
      .subscribe((event) => live.push(event));
    await until(
      async () => (await service.get(row.id))?.status === 'done' && runner.liveOf(row.id) === undefined,
      'the agent to finish',
    );
    following.unsubscribe();
    const watch = await (await service.conversationOf(row.id))!.watch(BACKGROUND_CONTEXT);
    const docs = JSON.parse(JSON.stringify(DocsPatch.strip(watch.value.docs))) as Record<
      string,
      Record<string, unknown>
    >;
    await watch.stop();
    expect(docs['pi.live']['run']).toBeUndefined();
    const patches = live.flatMap((event) =>
      event.type === EventType.ACTIVITY_DELTA ? (event as unknown as { patch: Operation[] }).patch : [],
    );
    expect(patches.length).toBeGreaterThan(0);
    expect(patches.find((op) => op.path.startsWith('/timing/') && op.op !== 'remove')).toMatchObject({
      value: { startedAt: expect.any(Number) },
    });
    const replay = (await new EventLogRepository(database).read(row.id)).map((stored) => stored.event);
    for (const events of [live, replay]) {
      const activity = events.filter((event) => (event as { activityType?: string }).activityType === 'pi.agent_live');
      expect(activity[0]).toMatchObject({ type: EventType.ACTIVITY_SNAPSHOT, messageId: `agent-live:${row.id}` });
      const snapshots = events.flatMap((event, index) => (event.type === EventType.MESSAGES_SNAPSHOT ? [index] : []));
      expect(snapshots.length).toBeGreaterThan(0);
      for (const index of snapshots)
        expect(events[index + 1]).toMatchObject({ type: EventType.ACTIVITY_SNAPSHOT, activityType: 'pi.agent_live' });
      expect(activityAfter(events)).toEqual({ docs, timing: {} });
      await firstValueFrom(
        from(events.filter((event) => event.type !== EventType.CUSTOM)).pipe(verifyEvents(false), toArray()),
      );
    }
  });

  it('waits for completion without an expiry while the agent is still working', async () => {
    let release!: () => void;
    let generating = false;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { models, model } = faux([
      async () => {
        generating = true;
        await pending;
        return fauxAssistantMessage('Finished.');
      },
    ]);
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'work', brief: 'Work.', model });
    await until(async () => generating, 'the held provider request');
    let returned = false;
    const waiting = service.wait(row.id).then((status) => {
      returned = true;
      return status;
    });
    try {
      // Let the SDK register the wait before simulating elapsed time.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(returned).toBe(false);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await vi.advanceTimersByTimeAsync(31 * 60 * 1000);
      expect(returned).toBe(false);
      vi.useRealTimers();
      release();
      expect(await waiting).toBe('done');
    } finally {
      vi.useRealTimers();
      release();
      await waiting;
    }
  });

  it('cancels a caller status wait without stopping the agent', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { models, model } = faux([
      async () => {
        await pending;
        return fauxAssistantMessage('Finished.');
      },
    ]);
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'work', brief: 'Work.', model });
    const aborter = new AbortController();
    const waiting = service.wait(row.id, aborter.signal).then(
      (status) => ({ status }),
      (error: unknown) => ({ error }),
    );
    try {
      aborter.abort(new Error('Caller stopped waiting.'));
      const outcome = await Promise.race([
        waiting,
        new Promise((resolve) => setTimeout(() => resolve('still waiting'), 100)),
      ]);
      expect(outcome).toMatchObject({ error: expect.objectContaining({ message: 'Caller stopped waiting.' }) });
      expect((await service.get(row.id))?.status).toBe('active');
    } finally {
      release();
      await waiting;
    }
    expect(await service.wait(row.id)).toBe('done');
  });

  it('lets more than four agents generate concurrently and records every request', async () => {
    let generating = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { models, model } = faux(
      Array.from({ length: 5 }, () => async () => {
        generating++;
        await pending;
        return fauxAssistantMessage('Done.');
      }),
    );
    await service.open(models);
    const rows: BgAgentRow[] = [];
    try {
      for (let i = 0; i < 5; i++)
        rows.push(
          await service.spawn({ threadId: 't1', name: `agent-${i}`, role: 'test', brief: 'Work concurrently.', model }),
        );
      await until(async () => generating === 5, 'all five model requests to start before any finishes', 5000);
      expect(
        await Promise.all(rows.map(async (row) => service.toAgent((await service.get(row.id)) as BgAgentRow).turns)),
      ).toEqual([1, 1, 1, 1, 1]);
    } finally {
      release();
    }
    await Promise.all(rows.map(async (row) => expect(await service.wait(row.id)).toBe('done')));
  }, 15_000);

  it('lets an agent run as many turns as it needs without a budget or cap question', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('bash', { command: 'cat README.md' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('bash', { command: 'cat README.md' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('bash', { command: 'cat README.md' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Read it three times.'),
    ]);
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'docs', role: 'docs', brief: 'Docs.', model });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    expect(await service.userQuestions('t1')).toEqual([]);
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow)).toMatchObject({ turns: 4 });
  });

  it('survives a backend kill: the next backend takes the store over, holds the agent for its running command, and goes on when the user discards it', async () => {
    const marker = join(dir, 'command-started');
    const command = `printf started > '${marker.replaceAll("'", "'\\''")}'; sleep 5`;
    const worker = spawn(
      process.execPath,
      [join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'killed-backend.mjs'), dir, command],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    worker.stdout.on('data', (data) => (out += data));
    worker.stderr.on('data', (data) => (err += data));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The worker never got ready:\n${out}\n${err}`)), 30_000);
      worker.stdout.on('data', () => {
        if (out.includes('READY')) {
          clearTimeout(timer);
          resolve();
        }
      });
      worker.once('exit', () => reject(new Error(`The worker exited by itself:\n${out}\n${err}`)));
    });
    const id = /READY (\S+)/.exec(out)![1];
    const gone = new Promise((resolve) => worker.once('exit', resolve));
    worker.kill('SIGKILL');
    await gone;

    const { models } = faux([fauxAssistantMessage('Done after the restart.')]);
    await service.open(models);
    expect(JSON.parse(readFileSync(join(dir, LOCK_FILE), 'utf8'))).toMatchObject({ pid: process.pid, epoch: 2 });
    expect(await service.get(id)).toMatchObject({ status: 'blocked', cleanup: { command } });
    expect(service.holds.reasonOf(id)).toBe('cleanup');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await service.get(id))?.status).toBe('blocked'); // held: no request went out
    await service.discardCleanup(id);
    await until(async () => (await service.get(id))?.status === 'done', 'the agent to finish after the restart');
    const view = await (await service.conversationOf(id))!.context(BACKGROUND_CONTEXT);
    const result = view.entries.find((entry) => entry.kind === 'pi.tool-result');
    expect(JSON.stringify(result?.data)).toContain('interrupted');
    expect(JSON.stringify(view.entries.at(-1)?.model)).toContain('Done after the restart.');
    expect(await service.get(id)).toMatchObject({ status: 'done', cleanup: null, ownerEpoch: 2 });
  }, 60_000);

  it('closes the store when recovery fails after it opened, gives up the lock, and recovers again on retry', async () => {
    await agents.insert(
      {
        id: '91',
        threadId: 'gone',
        name: 'offline',
        role: 'review',
        model: null,
        permission: 'read-only',
        brief: 'Review.',
        submissionId: '41',
        status: 'active',
        createdAt: Date.now(),
      },
      0,
    );
    const stop = vi.spyOn(service, 'stop').mockRejectedValueOnce(new Error('simulated failure to stop'));
    const { models } = faux([]);
    await expect(service.open(models)).rejects.toThrow('simulated failure to stop');
    expect(service.available()).toBe(false);
    expect(service.state()).toEqual({ enabled: false, reason: 'simulated failure to stop' });
    // Nothing of the failed start is left behind the released lock: another owner could take it.
    const other = await takeOwnerLock(dir);
    await other.release();
    await service.open(models);
    expect(service.state()).toEqual({ enabled: true });
    expect(stop).toHaveBeenCalledTimes(2);
    expect((await service.get('91'))?.status).toBe('stopped');
  }, 20_000);
});
