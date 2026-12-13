import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BaseEvent, EventType, verifyEvents } from '@ag-ui/client';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { applyPatch, type Operation } from 'fast-json-patch';
import { firstValueFrom, from, toArray } from 'rxjs';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_LIVE_SYNC_RUN } from '@pi-kit/protocol';
import { isPlainDatabase } from '../db/database-file-guards';
import { DatabaseService } from '../db/database.service';
import { ThreadsRepository } from '../db/threads.repository';
import { EventLogRepository } from '../db/event-log.repository';
import { MetaRepository } from '../db/meta.repository';
import { ThreadsService } from '../threads/threads.service';
import { BgAgentRunner } from './bg-agent-runner';
import { type BgAgentRow, BgAgentsRepository } from './bg-agents.repository';
import { DocsPatch } from './docs-patch';
import { BgAgentsService } from './bg-agents.service';
import { LOCK_FILE, takeOwnerLock } from './durable-storage';
import type { ProtectionBinding } from '../db/thread-protection.repository';
import { SandboxPackage, type ThreadProtectionService } from '../pi/thread-protection.service';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { type RunPolicy, RunPolicyScope } from '../pi/run-policy';
import { AgentRunPolicies } from './agent-run-policies';

let dir: string;
let project: string;
let database: DatabaseService;
let agents: BgAgentsRepository;
let service: BgAgentsService;

/** A faux pi-ai `Models` with scripted answers, and the model it serves as `provider/modelId`. */
function faux(responses: Parameters<ReturnType<typeof fauxProvider>['setResponses']>[0]) {
  const models = createModels();
  const provider = fauxProvider();
  models.setProvider(provider.provider);
  provider.setResponses(responses);
  return { models, model: `${provider.getModel().provider}/${provider.getModel().id}`, provider };
}
const until = async (check: () => boolean | Promise<boolean>, label: string, timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
/** The `pi.agent_live` content a client holds after `events`, as they come over the wire: a snapshot replaces it, a delta patches it. */
const activityAfter = (events: BaseEvent[]): { docs: Record<string, Record<string, unknown>> } | undefined =>
  (
    JSON.parse(JSON.stringify(events)) as {
      type: EventType;
      activityType?: string;
      content?: unknown;
      patch?: Operation[];
    }[]
  )
    .filter((event) => event.activityType === 'pi.agent_live')
    .reduce<{ docs: Record<string, Record<string, unknown>> } | undefined>(
      (content, event) =>
        event.type === EventType.ACTIVITY_SNAPSHOT
          ? (event.content as { docs: Record<string, Record<string, unknown>> })
          : applyPatch(content, event.patch ?? []).newDocument,
      undefined,
    );
const delivered: { threadId: string; content: string; details: unknown }[] = [];
const deliveredUnder: (RunPolicy | undefined)[] = [];
let runner: BgAgentRunner;
let deliveryFailures: { failed: number; left: number };
const make = (protection = ThreadProtectionTesting.bypass()): BgAgentsService => {
  const failures = (deliveryFailures = { failed: 0, left: 0 });
  runner = new BgAgentRunner(new EventLogRepository(database));
  return new BgAgentsService(
    { dataDir: dir },
    database,
    agents,
    {
      cwdOf: async () => project,
      deliver: async (threadId, message) => {
        if (failures.left > 0) {
          failures.left--;
          failures.failed++;
          throw new Error('The session is temporarily unavailable.');
        }
        deliveredUnder.push(RunPolicyScope.current());
        delivered.push({ threadId, content: message.content, details: message.details });
      },
      allowed: async () => undefined,
      isolate: async () => {
        throw new Error('no worktrees here');
      },
      discard: async () => undefined,
    },
    runner,
    protection,
  );
};

/** The parent cannot take the service's next `count` deliveries, as a session that fails to open behaves; `failed` counts the refusals. */
const refuseDeliveries = (count: number) => {
  deliveryFailures.left = count;
  return deliveryFailures;
};
const pendingDeliveries = async (): Promise<number> =>
  (await database.db
    .prepare('SELECT COUNT(*) AS n FROM agent_deliveries WHERE settled_at IS NULL')
    .get<{ n: number }>())!.n;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pk-bg-service-'));
  project = join(dir, 'project');
  rmSync(project, { recursive: true, force: true });
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  project = dir;
  database = await DatabaseService.create({ dataDir: dir });
  agents = new BgAgentsRepository(database);
  const threads = new ThreadsRepository(database);
  for (const id of ['t1', 't2', 'governed', 'protected', 'off'])
    await threads.insertDraft({ id, sessionPath: join(dir, id + '.jsonl'), cwd: dir });
  delivered.length = 0;
  deliveredUnder.length = 0;
  service = make();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await service.close();
  await database.onApplicationShutdown();
  rmSync(dir, { recursive: true, force: true });
});

describe('BgAgentsService under a run policy', () => {
  const refusals = { credential: 'No policy credential.', local: 'Local models are off.' };
  const watched = (responses: Parameters<typeof faux>[0]) => {
    const made = faux(responses);
    const requests: (RunPolicy | undefined)[] = [];
    const models = new Proxy(made.models, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key);
        if (key !== 'streamSimple' || typeof value !== 'function') return value;
        return (...args: unknown[]): unknown => {
          requests.push(RunPolicyScope.current());
          return Reflect.apply(value, target, args);
        };
      },
    });
    const provider = made.model.slice(0, made.model.indexOf('/'));
    return { ...made, models, requests, team: { keys: { [provider]: 'team-key' }, refusals } };
  };
  const start = (model: string) =>
    service.spawn({ threadId: 'governed', name: 'one', role: 'worker', brief: 'Work.', model });

  it('does not retry a finished restricted child under the parent’s local credentials after restart', async () => {
    const first = watched([fauxAssistantMessage('Done.')]);
    const refusals = refuseDeliveries(Infinity);
    await service.open(first.models);
    const row = await RunPolicyScope.run(first.team, () => start(first.model));
    await until(() => refusals.failed > 0, 'the restricted delivery failed');
    expect((await service.get(row.id))?.status).toBe('done');
    expect(await pendingDeliveries()).toBe(1);
    await service.close();
    service = make();
    await service.open(faux([]).models);
    await service.retryDeliveries();
    expect(await pendingDeliveries()).toBe(0);
    expect(delivered).toEqual([]);
  });

  it('sends the requests and the report turn of an agent started in a restricted run under that run policy', async () => {
    const fixture = watched([fauxAssistantMessage('Done.')]);
    await service.open(fixture.models);
    const row = await RunPolicyScope.run({ ...fixture.team, skillContext: 'Skills.', adoptDefaultModel: true }, () =>
      start(fixture.model),
    );
    await until(async () => delivered.length === 1, 'the ending told to the thread');
    expect((await service.get(row.id))?.status).toBe('done');
    expect(fixture.requests).toEqual([fixture.team]);
    expect(deliveredUnder).toEqual([fixture.team]);
  });

  it('keeps an agent started outside a run policy outside one, although the store was opened inside a restricted run', async () => {
    const fixture = watched([fauxAssistantMessage('Done.')]);
    await RunPolicyScope.run(fixture.team, () => service.open(fixture.models));
    await start(fixture.model);
    await until(async () => delivered.length === 1, 'the ending told to the thread');
    expect(fixture.requests).toEqual([undefined]);
    expect(deliveredUnder).toEqual([undefined]);
  });

  it('refuses to start an agent on a model the run policy refuses, and to hand work to an agent from outside the policy', async () => {
    const fixture = watched([fauxAssistantMessage('Done.')]);
    await service.open(fixture.models);
    const off = { keys: {}, localModelsDisabled: true, refusals };
    await expect(RunPolicyScope.run(off, () => start(fixture.model))).rejects.toThrow('Local models are off.');
    expect(await service.list('governed')).toEqual([]);
    const row = await start(fixture.model);
    await until(async () => (await service.get(row.id))?.status === 'done', 'the local agent done');
    await expect(
      RunPolicyScope.run(fixture.team, () => service.send(row.id, 'More.', 'followUp', 'second')),
    ).rejects.toThrow(AgentRunPolicies.OUTSIDE);
    expect(fixture.requests).toEqual([undefined]);
  });

  it('holds an agent of a restricted run after a restart, when its policy is gone: no request, no more work, only a stop', async () => {
    const first = watched([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Go on?', kind: 'user' })], { stopReason: 'toolUse' }),
    ]);
    await service.open(first.models);
    const row = await RunPolicyScope.run(first.team, () => start(first.model));
    await until(async () => (await service.userQuestions('governed')).length === 1, 'question waiting');
    await service.close();
    service = make();
    const second = watched([fauxAssistantMessage('Never sent.')]);
    await service.open(second.models);
    expect((await service.get(row.id))?.status).toBe('blocked');
    await expect(service.send(row.id, 'More.', 'followUp', 'second')).rejects.toThrow(AgentRunPolicies.ENDED);
    await expect(service.resumeAgent(row.id)).rejects.toThrow(AgentRunPolicies.ENDED);
    expect(second.requests).toEqual([]);
    await service.stop(row.id);
    expect((await service.get(row.id))?.status).toBe('stopped');
  });

  it('gives a finished agent of a restricted run no more work once a restart ended its policy', async () => {
    const first = watched([fauxAssistantMessage('Done.')]);
    await service.open(first.models);
    const row = await RunPolicyScope.run(first.team, () => start(first.model));
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent done');
    await service.close();
    service = make();
    const second = watched([fauxAssistantMessage('Never sent.')]);
    await service.open(second.models);
    await expect(service.send(row.id, 'More.', 'followUp', 'second')).rejects.toThrow(AgentRunPolicies.ENDED);
    expect(second.requests).toEqual([]);
  });
});

describe('BgAgentsService', () => {
  function protectionFixture(mode: 'bypass' | 'sandboxed' = 'sandboxed') {
    let binding: ProtectionBinding = { version: 1, mode, generation: 7, experimentalWindowsAccepted: false };
    const client = {
      request: vi.fn(async () => ({ ok: true, value: undefined })),
      close: vi.fn(async () => undefined),
    };
    const owner = vi.fn(async () => client);
    const release = vi.fn(async () => undefined);
    const setAgentGuard = vi.fn();
    const protection = {
      binding: () => ({ ...binding }),
      owner,
      release,
      forget: release,
      setAgentGuard,
    } as unknown as ThreadProtectionService;
    vi.spyOn(SandboxPackage, 'load').mockImplementation(async (entry) => {
      if (entry !== 'durable') throw new Error('The agents never load the sandbox core directly.');
      return (await import('@pi-kit/sandbox/durable')) as never;
    });
    return {
      protection,
      owner,
      release,
      setAgentGuard,
      change: (mode: 'bypass' | 'sandboxed') => {
        binding = { ...binding, mode, generation: 8 };
      },
    };
  }

  it('persists child protection before submission and keeps it after parent opt-out and restart', async () => {
    const fixture = protectionFixture();
    service = make(fixture.protection);
    const first = faux([fauxAssistantMessage('First task done.')]);
    await service.open(first.models);
    const row = await service.spawn({
      threadId: 'protected',
      name: 'one',
      role: 'worker',
      brief: 'Work.',
      model: first.model,
    });
    await until(async () => (await service.get(row.id))?.status === 'done', 'protected task done');
    expect(fixture.owner).toHaveBeenCalledWith(
      `agent:${row.id}`,
      project,
      expect.objectContaining({ mode: 'sandboxed', generation: 7 }),
    );
    fixture.change('bypass');
    await service.close();
    expect(fixture.release).toHaveBeenCalledWith(`agent:${row.id}`);
    fixture.owner.mockClear();
    service = make(fixture.protection);
    await service.open(faux([fauxAssistantMessage('Second task done.')]).models);
    await service.send(row.id, 'More work.', 'followUp', 'second');
    await until(async () => fixture.owner.mock.calls.length > 0, 'saved owner binding');
    expect(fixture.owner).toHaveBeenCalledWith(
      `agent:${row.id}`,
      project,
      expect.objectContaining({ mode: 'sandboxed', generation: 7 }),
    );
  });

  it('keeps saved Bypass children off the sandbox even when the parent opts in later', async () => {
    const fixture = protectionFixture('bypass');
    service = make(fixture.protection);
    const first = faux([fauxAssistantMessage('First task done.')]);
    await service.open(first.models);
    const row = await service.spawn({
      threadId: 'off',
      name: 'legacy',
      role: 'worker',
      brief: 'Work.',
      model: first.model,
    });
    await until(async () => (await service.get(row.id))?.status === 'done', 'bypass task done');
    fixture.change('sandboxed');
    await service.close();
    service = make(fixture.protection);
    await service.open(faux([fauxAssistantMessage('Second task done.')]).models);
    await service.send(row.id, 'More work.', 'followUp', 'second');
    await until(async () => (await service.get(row.id))?.status === 'done', 'saved bypass task done');
    expect(fixture.owner).not.toHaveBeenCalled();
  });

  it('holds interrupted protected work before resume and generic resume cannot replay it', async () => {
    const fixture = protectionFixture();
    service = make(fixture.protection);
    const first = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Wait for review?', kind: 'user' })], {
        stopReason: 'toolUse',
      }),
    ]);
    await service.open(first.models);
    const row = await service.spawn({
      threadId: 'protected',
      name: 'held',
      role: 'worker',
      brief: 'Work.',
      model: first.model,
    });
    await until(async () => (await service.userQuestions('protected')).length === 1, 'question waiting');
    expect(await fixture.setAgentGuard.mock.calls[0][0]('protected')).toBe(true);
    await service.close();
    fixture.owner.mockClear();
    service = make(fixture.protection);
    await service.open(faux([]).models);
    expect((await service.get(row.id))?.status).toBe('blocked');
    await expect(service.resumeAgent(row.id)).rejects.toThrow(/cannot be replayed/);
    await expect(service.discardCleanup(row.id)).rejects.toThrow(/cannot be replayed/);
    await expect(service.send(row.id, 'retry', 'steer', 'retry')).rejects.toThrow(/cannot be replayed/);
    expect(fixture.owner).not.toHaveBeenCalled();
    await service.stop(row.id);
    expect(fixture.release).toHaveBeenCalledWith(`agent:${row.id}`);
  });

  it('stops an agent whose sandbox fails to start instead of leaving it at work', async () => {
    const fixture = protectionFixture();
    fixture.owner.mockRejectedValueOnce(new Error('The sandbox is unavailable.'));
    service = make(fixture.protection);
    const first = faux([fauxAssistantMessage('Never.')]);
    await service.open(first.models);
    await expect(
      service.spawn({ threadId: 'protected', name: 'one', role: 'worker', brief: 'Work.', model: first.model }),
    ).rejects.toThrow('The sandbox is unavailable.');
    expect(await fixture.setAgentGuard.mock.calls[0][0]('protected')).toBe(false);
    expect(fixture.release).toHaveBeenCalled();
  });

  it('keeps background agents available without a credential store', async () => {
    await service.close();
    await database.onApplicationShutdown();
    dir = mkdtempSync(join(tmpdir(), 'pk-bg-plain-')); // a data folder with a plaintext pi-kit.sqlite: no key
    database = await DatabaseService.create({ dataDir: dir });
    agents = new BgAgentsRepository(database);
    service = make();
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
    database = await DatabaseService.create({ dataDir: dir });
    agents = new BgAgentsRepository(database);
    service = make();
    const { models, model } = faux([fauxAssistantMessage('Retain this conversation across protection changes.')]);
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'worker', brief: 'Work.', model });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    await service.close();
    expect(isPlainDatabase(join(dir, 'bg-agents.sqlite'))).toBe(true);
    await database.onApplicationShutdown();

    for (const restart of [0, 1]) {
      database = await DatabaseService.create({ dataDir: dir });
      agents = new BgAgentsRepository(database);
      service = make();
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

  it('delivers a report to the thread once, answers agent_send and agent_wait, and a deleted thread takes its agents along', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('report', { text: 'Tests pass.' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Still here?'),
      fauxAssistantMessage('Bye.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    expect(await service.wait(row.id)).toBe('done');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({
      threadId: 't1',
      content: 'Report from agent "tester": Tests pass.',
      details: { agentId: row.id, name: 'tester' },
    });
    expect((delivered[0].details as { reportId: string }).reportId).toBeTruthy();
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow)).toMatchObject({
      id: row.id,
      name: 'tester',
      status: 'done',
      report: 'Tests pass.',
      blocked: null,
    });
    expect(Object.keys(service.toAgent((await service.get(row.id)) as BgAgentRow))).not.toContain('cleanup');
    // A follow-up that ends without a report is told to the main agent all the same: the old report answered the old task.
    await service.send(row.id, 'One more thing.', 'followUp', 'send:c9');
    await until(
      async () => delivered.length === 2 && (await service.get(row.id))?.status === 'done',
      'the follow-up to finish',
    );
    expect(delivered[1]).toMatchObject({
      threadId: 't1',
      content: 'Agent "tester" ended without a report.',
      details: { agentId: row.id, name: 'tester', ref: expect.stringMatching(/^end:/) },
    });
    const log = new EventLogRepository(database);
    expect(await log.count(row.id)).toBeGreaterThan(0);
    await service.deleteThread('t1');
    expect(await service.list('t1')).toEqual([]);
    expect(await log.count(row.id)).toBe(0); // the transcript goes with the agent
  });

  it('tells the main agent when a run fails, once, and not when the agent was stopped', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([], { stopReason: 'error', errorMessage: '401 Unauthorized' }),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'broken', role: 'tester', brief: 'Test.', model });
    expect(await service.wait(row.id)).toBe('failed');
    await until(async () => delivered.length === 1, 'the failure to reach the thread');
    expect(delivered[0]).toMatchObject({
      threadId: 't1',
      content: expect.stringMatching(/^Agent "broken" failed: /),
      details: { agentId: row.id, name: 'broken', ref: expect.stringMatching(/^end:/) },
    });
    // Its transcript replays to the live state it ended in: why the run ended without an answer, nothing in flight.
    const replayed = async () =>
      activityAfter((await new EventLogRepository(database).read(row.id)).map((stored) => stored.event))?.docs[
        'pi.live'
      ];
    await until(async () => (await replayed())?.['runFailure'] !== undefined, 'the failure in the replayed live state');
    expect(await replayed()).toMatchObject({ runFailure: { reason: 'model_error' } });
    expect((await replayed())?.['run']).toBeUndefined();
    // A change while it is idle is a sync run in its log: counted on the agent, and the thread's list told, so a transcript joins.
    const syncs = service.toAgent((await service.get(row.id))!).liveSyncs;
    expect(syncs).toEqual(expect.any(Number));
    const told: string[] = [];
    const quiet = service.onChange((threadId) => void told.push(threadId));
    await (await service.conversationOf(row.id))!.configure({ maxTurns: 3 }, BACKGROUND_CONTEXT);
    await until(async () => service.toAgent((await service.get(row.id))!).liveSyncs === syncs + 1, 'the sync run');
    await until(async () => told.includes('t1'), 'the change listener');
    quiet();
    expect(told).toContain('t1');
    const logged = (await new EventLogRepository(database).read(row.id)).map((stored) => stored.event);
    const sync = logged
      .map(
        (event) =>
          event.type === EventType.RUN_STARTED &&
          String((event as { runId?: string }).runId).startsWith(AGENT_LIVE_SYNC_RUN),
      )
      .lastIndexOf(true);
    expect(logged.slice(sync + 1).map((event) => event.type)).toEqual([
      EventType.ACTIVITY_DELTA,
      EventType.RUN_FINISHED,
    ]);
    expect(JSON.stringify(logged[sync + 1])).toContain('/docs/pi.agent/maxTurns');
    // A restart follows only unfinished agents: the failure is not said again.
    await service.close();
    await service.open(models);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(delivered).toHaveLength(1);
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

  it('routes a main question to the thread once, settles it with agent_reply, and shows "answered by main agent"', async () => {
    const { models, model } = faux([
      fauxAssistantMessage(
        [fauxToolCall('ask', { question: 'Must mul accept bigint?', kind: 'main', choices: ['yes', 'no'] })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Numbers only, then.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    // A transcript opened now follows the agent live, through the same observable the runtime streams to a client.
    const live: { type: string; content?: string }[] = [];
    const following = runner
      .connect({ threadId: row.id, agentId: 'pi-bg' } as never)
      .subscribe((event) => live.push(event as { type: string; content?: string }));
    await until(async () => delivered.length > 0, 'the question to reach the thread');
    expect(delivered[0]).toMatchObject({
      threadId: 't1',
      content: expect.stringContaining('Question from agent "tester"'),
    });
    expect(delivered[0].content).toContain('Choices: yes | no');
    const { questionId } = delivered[0].details as { questionId: string; ref: string };
    expect((delivered[0].details as { ref: string }).ref).toBe(questionId);
    await until(
      async () => service.toAgent((await service.get(row.id)) as BgAgentRow).question?.id === questionId,
      'the panel to show the question',
    );
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow).question).toMatchObject({
      kind: 'main',
      choices: ['yes', 'no'],
      forwarded: false,
      expiresAt: null,
    });
    expect(await service.userQuestions('t1')).toEqual([]);
    await expect(service.answerInterrupt('agent-question:nope:x', { value: 'y' })).rejects.toThrow('no question');
    expect(await service.answerInterrupt('not-an-agent-question', { value: 'y' })).toBe(false);
    await service.reply(row.id, questionId, 'No, numbers only.');
    await expect(service.reply(row.id, questionId, 'Again?')).rejects.toThrow('already answered');
    await until(
      async () => (await service.get(row.id))?.status === 'done' && delivered.length === 2,
      'the agent to finish',
    );
    expect(delivered[1].content).toBe('Agent "tester" ended without a report.'); // no receipt for the main agent's own answer
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow)).toMatchObject({
      question: null,
      answered: { question: 'Must mul accept bigint?', text: 'No, numbers only.', by: 'main' },
    });
    const view = await (await service.conversationOf(row.id))!.context(BACKGROUND_CONTEXT);
    const result = view.entries.find((entry) => entry.kind === 'pi.tool-result')?.model?.[0] as {
      content?: { text?: string }[];
    };
    expect(result.content?.[0]?.text).toBe('Answered by main agent: No, numbers only.');
    // The agent's transcript (the `pi-bg` log the runner follows) carries the call and its result as they happened.
    const logged = (await new EventLogRepository(database).read(row.id)).map(
      (stored) => stored.event as { type: string; toolCallName?: string; content?: string },
    );
    expect(logged.some((event) => event.type === 'TOOL_CALL_START' && event.toolCallName === 'ask')).toBe(true);
    expect(logged.find((event) => event.type === 'TOOL_CALL_RESULT')?.content).toContain('Answered by main agent');
    // What a client replays passes the AG-UI verifier, so the transcript does not break on it.
    await firstValueFrom(
      from(logged.filter((event) => event.type !== 'CUSTOM') as unknown as BaseEvent[]).pipe(
        verifyEvents(false),
        toArray(),
      ),
    );
    await until(
      async () =>
        live.some((event) => event.type === 'TOOL_CALL_RESULT' && !!event.content?.includes('Answered by main agent')),
      'the live follower to get the answer',
    );
    following.unsubscribe();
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

  it('settles a main question the main agent answers within the very turn that delivers it (the delivery waits for the turn)', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Which runner?', kind: 'main' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('node:test it is.'),
    ]);
    await service.open(models);
    await service.close();
    // A thread host whose delivery is the main agent's whole turn, reply included, as pi's `sendCustomMessage` with a turn behaves.
    service = new BgAgentsService(
      { dataDir: dir },
      database,
      agents,
      {
        cwdOf: async () => project,
        deliver: async (_threadId, message) =>
          void (
            message.customType === 'pikit.agent-question' &&
            (await service.reply(message.details.agentId, message.details.questionId as string, 'node:test'))
          ),
        allowed: async () => undefined,
        isolate: async () => {
          throw new Error('no worktrees here');
        },
        discard: async () => undefined,
      },
      new BgAgentRunner(new EventLogRepository(database)),
      ThreadProtectionTesting.bypass(),
    );
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish', 20_000);
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow)).toMatchObject({
      question: null,
      answered: { text: 'node:test', by: 'main' },
    });
  });

  it('keeps a report the parent could not take across a restart and hands it over once', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('report', { text: 'Tests pass.' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Done.'),
    ]);
    const refusals = refuseDeliveries(Number.POSITIVE_INFINITY);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    await until(() => refusals.failed > 0, 'the refused handoff');
    expect(delivered).toEqual([]);
    expect(await pendingDeliveries()).toBe(1);
    await service.close();

    service = make();
    await service.open(faux([]).models);
    await until(async () => (await pendingDeliveries()) === 0, 'the kept report after the restart');
    // Settled once handed over: a further retry does not tell it twice.
    await service.retryDeliveries();
    expect(delivered).toEqual([
      expect.objectContaining({ threadId: 't1', content: 'Report from agent "tester": Tests pass.' }),
    ]);
  });

  it('retries a main question the parent could not take, tells it once, and lets the answer through', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Which runner?', kind: 'main' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('node:test it is.'),
    ]);
    const refusals = refuseDeliveries(1);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    await until(() => refusals.failed === 1, 'the refused question');
    expect(delivered).toEqual([]);
    await until(async () => {
      await service.retryDeliveries();
      return delivered.length === 1;
    }, 'the question on retry');
    const { questionId } = delivered[0].details as { questionId: string };
    expect(delivered[0].content).toContain('Which runner?');
    // The ask tool running again (a restart) finds the question told.
    await (service as unknown as { questions: { asked(id: string, q: string): Promise<void> } }).questions.asked(
      row.id,
      questionId,
    );
    await service.retryDeliveries();
    expect(delivered).toHaveLength(1);
    await service.reply(row.id, questionId, 'node:test');
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
  });

  it("a user question (and a forwarded one) is the thread's to answer: a dialog in the thread state, the answer verbatim to the agent, a receipt to the main agent", async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Cover negative numbers too?', kind: 'main' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(
        [fauxToolCall('ask', { question: 'Change greet?', kind: 'user', choices: ['Keep as is', 'Change it'] })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Done.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'reviewer', role: 'reviewer', brief: 'Review.', model });
    await until(async () => delivered.length > 0, 'the main question');
    const first = (delivered[0].details as { questionId: string }).questionId;
    await service.forward(row.id, first, 'Your call.');
    await expect(service.reply(row.id, first, 'Yes')).rejects.toThrow('forwarded');
    expect(await service.userQuestions('t1')).toEqual([
      {
        id: `agent-question:${row.id}:${first}`,
        agentId: row.id,
        request: {
          method: 'input',
          title: 'Cover negative numbers too?',
          message: 'Your call.',
          agent: 'reviewer',
          toolCallId: expect.any(String),
        },
      },
    ]);
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow).question).toMatchObject({
      kind: 'user',
      forwarded: true,
      note: 'Your call.',
    });
    expect(await service.answerInterrupt(`agent-question:${row.id}:${first}`, { value: 'Yes' })).toBe(true);
    await until(async () => delivered.length === 2, 'the receipt');
    expect(delivered[1]).toMatchObject({
      content: 'The user answered agent "reviewer"\'s question "Cover negative numbers too?": Yes',
      details: { agentId: row.id, name: 'reviewer', ref: `${first}/answer` },
    });
    // The second question goes to the user directly: no message to the main agent, a select dialog in the thread.
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the user question');
    expect(delivered).toHaveLength(2);
    const [dialog] = await service.userQuestions('t1');
    expect(dialog.request).toMatchObject({ method: 'select', options: ['Keep as is', 'Change it'], agent: 'reviewer' });
    await expect(service.reply(row.id, dialog.id.split(':')[2], 'Keep as is')).rejects.toThrow('for the user');
    await service.answer(row.id, dialog.id.split(':')[2], 'cancelled', null);
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    expect(await service.userQuestions('t1')).toEqual([]);
    expect(delivered[2].content).toContain('dismissed');
    const view = await (await service.conversationOf(row.id))!.context(BACKGROUND_CONTEXT);
    const results = view.entries
      .filter((entry) => entry.kind === 'pi.tool-result')
      .map((entry) => (entry.model?.[0] as { content?: { text?: string }[] }).content?.[0]?.text);
    expect(results).toEqual([
      'Answered by the user: Yes',
      'The question was dismissed without an answer. Decide yourself and go on.',
    ]);
  });

  it.each(['deleting', 'missing'] as const)(
    'cancels a durable question on restart when the parent is %s',
    async (state) => {
      const { models, model } = faux([
        fauxAssistantMessage([fauxToolCall('ask', { question: 'Continue?', kind: 'user' })], { stopReason: 'toolUse' }),
      ]);
      await service.open(models);
      const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'worker', brief: 'Ask.', model });
      await until(async () => (await service.userQuestions('t1')).length === 1, 'a durable question');
      await service.close();
      const threads = new ThreadsRepository(database);
      if (state === 'deleting') await threads.beginDeletion((await threads.get('t1'))!, 'delete');
      else await threads.delete('t1');
      expect(await agents.unfinished()).toEqual([]);
      service = make();
      await service.open(faux([]).models);
      expect((await service.get(row.id))?.status).toBe('stopped');
      await (await service.conversationOf(row.id))!.waitForIdle(BACKGROUND_CONTEXT);
      expect(await service.userQuestions('t1')).toEqual([]);
      expect(delivered).toEqual([]);
    },
  );

  it('keeps a question open until answered beyond a legacy deadline and across restart', async () => {
    const { models, model } = faux([
      fauxAssistantMessage(
        [fauxToolCall('ask', { question: 'Which style?', kind: 'user', default: 'fallback', timeoutMs: 1000 })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Accepted.'),
    ]);
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'docs', role: 'docs', brief: 'Ask.', model });
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the question');
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await service.userQuestions('t1')).toHaveLength(1);
    expect((await service.userQuestions('t1'))[0].request.expiresAt).toBeUndefined();
    expect(service.toAgent((await service.get(row.id))!).question?.expiresAt).toBeNull();
    await service.close();
    await service.open(models);
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the recovered question');
    await service.answerInterrupt((await service.userQuestions('t1'))[0].id, { value: 'My choice' });
    expect(await service.wait(row.id)).toBe('done');
    expect(service.toAgent((await service.get(row.id))!).answered).toMatchObject({ by: 'user', text: 'My choice' });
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

  it('accepts one concurrent answer and delivers only that answer to the agent and main thread', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Which implementation?', kind: 'user' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('Accepted.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'implement', brief: 'Ask first.', model });
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the user question');
    const [dialog] = await service.userQuestions('t1');
    const choices = ['First implementation', 'Second implementation'];
    const replies = await Promise.allSettled(choices.map((value) => service.answerInterrupt(dialog.id, { value })));
    expect(replies.filter((reply) => reply.status === 'fulfilled')).toHaveLength(1);
    const rejected = replies.find((reply) => reply.status === 'rejected');
    expect(rejected?.status === 'rejected' && String(rejected.reason)).toContain('already answered');
    const accepted = choices[replies.findIndex((reply) => reply.status === 'fulfilled')];
    await until(async () => (await service.get(row.id))?.status === 'done', 'the answered agent to finish');
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow).answered).toMatchObject({
      by: 'user',
      text: accepted,
    });
    await until(async () => delivered.length === 2, 'the end of the run to reach the thread');
    expect(delivered[0].content).toContain(`: ${accepted}`);
    expect(delivered[1].content).toBe('Agent "worker" ended without a report.');
    const log = new EventLogRepository(database);
    await until(
      async () => (await log.read(row.id)).some((stored) => stored.event.type === 'TOOL_CALL_RESULT'),
      'the durable tool result',
    );
    const result = (await log.read(row.id)).find((stored) => stored.event.type === 'TOOL_CALL_RESULT')?.event;
    expect(result && 'content' in result ? result.content : undefined).toBe(`Answered by the user: ${accepted}`);
  });

  it('refuses to spawn while the project has switched agents off, with the reason', async () => {
    const { models, model } = faux([fauxAssistantMessage('Never.')]);
    await service.open(models);
    await service.close();
    service = new BgAgentsService(
      { dataDir: dir },
      database,
      agents,
      {
        cwdOf: async () => project,
        deliver: async () => undefined,
        allowed: async () => 'Background agents are off for this project: switch them on in Settings › Projects.',
        isolate: async () => {
          throw new Error('no');
        },
        discard: async () => undefined,
      },
      new BgAgentRunner(new EventLogRepository(database)),
      ThreadProtectionTesting.bypass(),
    );
    await service.open(models);
    await expect(service.spawn({ threadId: 't1', name: 'a', role: 'r', brief: 'b', model })).rejects.toThrow(
      'switch them on',
    );
    expect(await service.list('t1')).toEqual([]);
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

  it('turns a blocked action into a question: Deny keeps the file as it is, Allow once lets the call through, Allow all stops the asking', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'first' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'second' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'third' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'fourth' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Done.'),
    ]);
    await service.open(models);
    const starts: string[] = [];
    service.onToolStart((start) => {
      starts.push(`${start.toolName} ${start.args['path']} in ${start.cwd}`);
    });
    const row = await service.spawn({ threadId: 't1', name: 'reviewer', role: 'reviewer', brief: 'Review.', model });
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the block question');
    const first = (await service.userQuestions('t1'))[0];
    expect(first.request).toMatchObject({
      method: 'select',
      options: ['Allow once', 'Allow all', 'Deny'],
      agent: 'reviewer',
    });
    expect(first.request.title).toContain('wants to run write on notes.md');
    await service.answerInterrupt(first.id, { value: 'Deny' });
    await until(
      async () =>
        (await service.userQuestions('t1')).length === 1 && (await service.userQuestions('t1'))[0].id !== first.id,
      'the second block question',
    );
    expect(existsSync(join(dir, 'notes.md'))).toBe(false);
    await service.answerInterrupt((await service.userQuestions('t1'))[0].id, { value: 'Allow once' });
    await until(
      async () =>
        (await service.userQuestions('t1')).length === 1 && readFileSync(join(dir, 'notes.md'), 'utf8') === 'second',
      'the third block question',
    );
    // "Allow all": the third write goes through, the fourth is not asked about, and the agent is `edit` from here on.
    await service.answerInterrupt((await service.userQuestions('t1'))[0].id, { value: 'Allow all' });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toBe('fourth');
    expect((await service.get(row.id))?.permission).toBe('edit');
    expect(starts).toEqual([`write notes.md in ${dir}`, `write notes.md in ${dir}`, `write notes.md in ${dir}`]);
    const view = await (await service.conversationOf(row.id))!.context(BACKGROUND_CONTEXT);
    const results = view.entries
      .filter((entry) => entry.kind === 'pi.tool-result')
      .map((entry) => entry.model?.[0] as { isError?: boolean; content?: { text?: string }[] });
    expect(results[0].isError).toBe(true);
    expect(results[0].content?.[0]?.text).toContain('did not allow');
    expect(results[1].isError).toBeFalsy();
    expect(results[2].isError).toBeFalsy();
    expect(results[3].isError).toBeFalsy();
  });

  it("lets agents of one thread message each other: a message from the sender in the recipient's transcript", async () => {
    const { models, model } = faux([fauxAssistantMessage('Waiting.')]);
    await service.open(models);
    const recipient = await service.spawn({ threadId: 't1', name: 'tester', role: 'tests', brief: 'Wait.', model });
    expect(await service.wait(recipient.id)).toBe('done');
    const { provider } = faux([]);
    provider.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('agent_send', { agent: recipient.id, text: 'Cover greet too.', mode: 'followUp' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Sent.'),
      fauxAssistantMessage('Got it.'),
    ]);
    models.setProvider(provider.provider);
    const sender = await service.spawn({
      threadId: 't1',
      name: 'reviewer',
      role: 'review',
      brief: 'Tell tester.',
      model,
    });
    await until(
      async () =>
        (await service.get(sender.id))?.status === 'done' && (await service.get(recipient.id))?.status === 'done',
      'both to finish',
    );
    const view = await (await service.conversationOf(recipient.id))!.context(BACKGROUND_CONTEXT);
    const inputs = view.entries
      .filter((entry) => entry.kind === 'pi.user')
      .map((entry) => (entry.model?.[0] as { content?: unknown }).content);
    expect(inputs).toContain(`Message from agent "reviewer" (agent ${sender.id}): Cover greet too.`);
    const logged = (await new EventLogRepository(database).read(recipient.id)).map(
      (stored) => stored.event as { type: string; name?: string },
    );
    expect(logged.find((event) => event.type === 'SUBAGENT_STARTED')).toMatchObject({ name: 'reviewer' });
    expect(service.toAgent((await service.get(sender.id)) as BgAgentRow)).toMatchObject({ turns: 2 });
    // Another thread's agent is refused.
    const stranger = await service.spawn({ threadId: 't2', name: 'x', role: 'r', brief: 'b', model });
    await expect(
      (
        service as unknown as { sendFrom: (a: string, b: string, t: string, m: 'steer', r: string) => Promise<void> }
      ).sendFrom(sender.id, stranger.id, 'hi', 'steer', 'send:1'),
    ).rejects.toThrow('no agent');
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

  it('stops the children of a thread whose deletion fails and keeps their rows, transcripts and worktrees until it succeeds', async () => {
    let trash = (): void => {
      throw new Error('The session file is busy.');
    };
    const { rows, threads, host } = lifecycle({ trashSession: () => trash() });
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
    const log = new EventLogRepository(database);
    await until(async () => (await log.count(row.id)) > 0, 'the transcript');

    await expect(threads.remove('t1')).rejects.toThrow('The session file is busy.');
    expect(await rows.get('t1')).toBeDefined();
    expect(await service.get(row.id)).toMatchObject({ status: 'stopped' });
    expect(await log.count(row.id)).toBeGreaterThan(0);
    expect(discard).not.toHaveBeenCalled();

    trash = () => undefined;
    await threads.remove('t1');
    await until(async () => (await service.list('t1')).length === 0, 'the children gone with the deleted thread');
    expect(await log.count(row.id)).toBe(0);
    expect(discard).toHaveBeenCalledWith(expect.objectContaining({ path: dir, branch: 'agent-asker' }));
  }, 20_000);

  it('records a child that finishes while a refused deletion runs its checks, tells the parent, and leaves engine changes open', async () => {
    const { rows, events, threads } = lifecycle();
    threads.useEngineGate(async (_id, work) => work());
    let generating!: () => void;
    const ready = new Promise<void>((resolve) => {
      generating = resolve;
    });
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { models, model } = faux([
      async () => {
        generating();
        await held;
        return fauxAssistantMessage('Done.');
      },
    ]);
    await service.open(models);
    delivered.length = 0;
    const child = await service.spawn({ threadId: 't1', name: 'tester', role: 'worker', brief: 'Work.', model });
    await ready;
    await events.beginRun('t1', 'real-run');
    // The deletion's run check is held while the child finishes: the completion must not depend on the deletion's outcome.
    let checking!: () => void;
    const checked = new Promise<void>((resolve) => {
      checking = resolve;
    });
    let resume!: () => void;
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const lastRun = events.lastRun.bind(events);
    vi.spyOn(events, 'lastRun').mockImplementationOnce(async (id) => {
      checking();
      await resumed;
      return lastRun(id);
    });
    const refused = threads.remove('t1').then(
      () => null,
      (error: Error) => error.message,
    );
    await checked;
    let status: string | undefined;
    try {
      finish();
      status = await service.wait(child.id);
    } finally {
      finish();
      resume();
    }
    expect(await refused).toContain('Stop the run');
    await events.endRun('real-run', 'finished');

    expect(status).toBe('done');
    expect(await service.get(child.id)).toMatchObject({ status: 'done' });
    expect(delivered).toEqual([
      expect.objectContaining({ threadId: 't1', content: 'Agent "tester" ended without a report.' }),
    ]);
    expect(await rows.get('t1')).toBeDefined();
    expect(await rows.hasActiveAgents('t1')).toBe(false);
    const switched = await threads.patch('t1', { harness: { kind: 'freehand' } }).then(
      () => null,
      (error: Error) => error.message,
    );
    expect(switched ?? '').not.toContain('background agents');
  }, 20_000);

  /** A promise and the call that settles it. */
  const latch = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, opened };
  };
  /** A faux model whose first answer waits for `held`, so the child acts at a chosen point of the parent's deletion. */
  const heldChild = (
    first: ReturnType<typeof fauxAssistantMessage>,
    ...rest: ReturnType<typeof fauxAssistantMessage>[]
  ) => {
    const generating = latch();
    const held = latch();
    return {
      generating: generating.opened,
      release: held.open,
      ...faux([
        async () => {
          generating.open();
          await held.opened;
          return first;
        },
        ...rest,
      ]),
    };
  };
  /** Holds the deletion's stop of the children, after its SQLite claim; it then stops them, or fails with `failure`. */
  const holdStop = (failure?: string) => {
    const entered = latch();
    const proceed = latch();
    const stopThread = service.stopThread.bind(service);
    vi.spyOn(service, 'stopThread').mockImplementationOnce(async (id) => {
      entered.open();
      await proceed.opened;
      if (failure) throw new Error(failure);
      await stopThread(id);
    });
    return { entered: entered.opened, proceed: proceed.open };
  };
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
      await events.beginRun('t1', 'real-run');
      const checking = latch();
      const resume = latch();
      const lastRun = events.lastRun.bind(events);
      vi.spyOn(events, 'lastRun').mockImplementationOnce(async (id) => {
        checking.open();
        await resume.opened;
        return lastRun(id);
      });
      const refused = threads.remove('t1').then(
        () => null,
        (error: Error) => error.message,
      );
      await checking.opened;
      try {
        child.release();
        await until(() => delivered.length > 0, 'the explicit delivery', 5_000);
      } finally {
        child.release();
        resume.open();
      }
      expect(await refused).toContain('Stop the run');
      await events.endRun('real-run', 'finished');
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
    const stop = holdStop();
    const result = threads.remove('t1').then(
      () => null,
      (error: Error) => error.message,
    );
    await stop.entered;
    try {
      expect((await rows.get('t1'))?.deleting).toBe('delete');
      child.release();
      // The report is kept and the completion recorded without waiting for the deletion.
      await until(async () => (await service.get(row.id))?.status === 'done', 'the child to finish during the claim');
      expect(await service.get(row.id)).toMatchObject({ report: 'Tests pass.' });
      expect(delivered).toEqual([]);
    } finally {
      child.release();
      stop.proceed();
    }
    return { rows, row, refused: await result };
  };

  it('keeps a report sent during the deletion claim and tells the parent once when the deletion is refused', async () => {
    const { rows, row, refused } = await reportDuringClaim(busy);
    expect(refused).toContain('busy');
    expect(delivered).toEqual([
      expect.objectContaining({ threadId: 't1', content: 'Report from agent "tester": Tests pass.' }),
    ]);
    expect(await service.get(row.id)).toMatchObject({ status: 'done', report: 'Tests pass.' });
    expect(await rows.hasActiveAgents('t1')).toBe(false);
  }, 20_000);

  it('keeps a report the surviving parent cannot take right after a refused deletion, and tells it once on retry', async () => {
    const { row, refused } = await reportDuringClaim(busy, 1);
    expect(refused).toContain('busy');
    expect(delivered).toEqual([]);
    expect(await pendingDeliveries()).toBe(1);
    await service.retryDeliveries();
    await service.retryDeliveries();
    expect(delivered).toEqual([
      expect.objectContaining({ threadId: 't1', content: 'Report from agent "tester": Tests pass.' }),
    ]);
    expect(await pendingDeliveries()).toBe(0);
    expect(await service.get(row.id)).toMatchObject({ status: 'done', report: 'Tests pass.' });
  }, 20_000);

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
    const stop = holdStop('Reading the children failed.');
    const deletion = threads.remove('t1').then(
      () => null,
      (error: Error) => error.message,
    );
    await stop.entered;
    try {
      expect(await service.answerInterrupt(question.id, { value: 'yes' })).toBe(true);
      expect(delivered).toEqual([]);
    } finally {
      stop.proceed();
    }
    expect(await deletion).toContain('Reading the children failed.');
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    await until(() => delivered.length === 2, 'the receipt and the end of the run');
    await service.retryDeliveries();
    const refs = delivered.map((message) => (message.details as { ref: string }).ref);
    expect(refs.filter((ref) => ref.endsWith('/answer'))).toHaveLength(1);
    expect(delivered).toContainEqual(
      expect.objectContaining({ content: 'The user answered agent "tester"\'s question "Please choose": yes' }),
    );
  }, 20_000);

  it('records a child that finishes after the deletion claim when stopping the children fails, and tells the surviving parent', async () => {
    const { rows, threads } = lifecycle();
    threads.useEngineGate(async (_id, work) => work());
    const child = heldChild(fauxAssistantMessage('Done.'));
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
    const stop = holdStop('Reading the children failed.');
    const result = threads.remove('t1').then(
      () => null,
      (error: Error) => error.message,
    );
    await stop.entered;
    try {
      child.release();
      expect(await service.wait(row.id)).toBe('done');
      expect(delivered).toEqual([]);
    } finally {
      child.release();
      stop.proceed();
    }
    expect(await result).toContain('Reading the children failed.');
    expect(await service.get(row.id)).toMatchObject({ status: 'done' });
    expect(delivered).toEqual([
      expect.objectContaining({ threadId: 't1', content: 'Agent "tester" ended without a report.' }),
    ]);
    expect(await rows.hasActiveAgents('t1')).toBe(false);
    const switched = await threads.patch('t1', { harness: { kind: 'freehand' } }).then(
      () => null,
      (error: Error) => error.message,
    );
    expect(switched ?? '').not.toContain('background agents');
  }, 20_000);

  it('does not deliver a question kept during the deletion claim once the deletion stopped its agent', async () => {
    const { threads } = lifecycle({ trashSession: busy });
    const child = heldChild(
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Which runner?', kind: 'main' })], {
        stopReason: 'toolUse',
      }),
    );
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
    const stop = holdStop();
    const result = threads.remove('t1').then(
      () => null,
      (error: Error) => error.message,
    );
    await stop.entered;
    try {
      child.release();
      await until(
        async () => service.toAgent((await service.get(row.id)) as BgAgentRow).question !== null,
        'the question during the claim',
      );
    } finally {
      child.release();
      stop.proceed();
    }
    expect(await result).toContain('busy');
    expect(await service.get(row.id)).toMatchObject({ status: 'stopped' });
    expect(delivered).toEqual([]);
  }, 20_000);

  it('keeps an isolated child whose worktree removal failed for the cleanup retry, and removes both on retry', async () => {
    const { rows, threads, host } = lifecycle();
    let failing = true;
    const discard = vi.fn(async () => {
      if (failing) throw new Error('The workspace is busy.');
    });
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

    await threads.remove('t1');
    expect(await rows.get('t1')).toBeUndefined();
    expect((await rows.pendingCleanups()).map((cleanup) => cleanup.id)).toContain('t1');
    expect(discard).toHaveBeenCalledOnce();
    expect(await service.get(row.id)).toMatchObject({ status: 'stopped' });

    failing = false;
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
