import '../app/telemetry-off';
import * as loader from '../pi/load-pi';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { removalFiles } from './session-removal';
import { BgAgentsModule } from '../bg-agents/bg-agents.module';
import { BgAgentsRepository } from '../bg-agents/bg-agents.repository';
import { BgAgentsService } from '../bg-agents/bg-agents.service';
import { acpHarness, barrier, type EngineHost, setupEngineHost } from '../agui/testing/engine-host.testing';
import { importedConversation, scanDisk } from './pi-import.testing';

vi.mock('node:child_process', async (original) =>
  (await import('../agui/testing/acp-process.testing')).spawnFixtureAgent(original),
);

let host: EngineHost;
beforeEach(async () => {
  host = await setupEngineHost();
  vi.spyOn(loader, 'loadPi').mockResolvedValue(await import('@earendil-works/pi-coding-agent'));
});

async function backgroundFixture() {
  await importedConversation(host);
  const children = new BgAgentsRepository(host.db);
  const id = randomUUID();
  await children.insert(
    {
      id,
      threadId: host.threadId,
      name: 'offline',
      role: 'review',
      model: null,
      permission: 'read-only',
      brief: 'review',
      submissionId: null,
      status: 'active',
      createdAt: Date.now(),
    },
    0,
  );
  const noop = vi.fn();
  const agents = new BgAgentsService(
    { dataDir: host.dir },
    host.db,
    children,
    {} as never,
    { useActions: noop, forget: noop } as never,
    host.protection.service(),
  );
  const module = new BgAgentsModule(
    agents,
    {} as never,
    { setAgents: noop } as never,
    host.threads,
    { setAgentQuestions: noop, pushAgents: noop, touch: noop } as never,
    { useBackground: noop } as never,
    {} as never,
    {} as never,
  );
  module.onModuleInit();
  return { children, id, agents };
}

it('retains the Pi session for active, blocked and starting agents', async () => {
  const { children, id } = await backgroundFixture();
  const change = () => host.threads.patch(host.threadId, { harness: acpHarness });
  await expect(change()).rejects.toThrow(/background agents/);
  await children.update(id, 0, { status: 'blocked' });
  await expect(change()).rejects.toThrow(/background agents/);
  await children.update(id, 0, { status: 'done' });
  const started = barrier(),
    finish = barrier();
  const admission = host.threads.withAgentAdmission(host.threadId, async () => {
    started.resolve();
    await finish.promise;
  });
  await started.promise;
  try {
    await expect(change()).rejects.toThrow(/background agents/);
    await expect(host.threads.remove(host.threadId)).rejects.toThrow(/background agent/);
  } finally {
    finish.resolve();
    await admission;
  }
  expect((await change()).harness).toEqual(acpHarness);
  await expect(host.threads.withAgentAdmission(host.threadId, async () => undefined)).rejects.toThrow(/require Pi/);
}, 20000);

it('waits for child cleanup before deleting its parent and refuses new work in the meantime', async () => {
  const { children, id, agents } = await backgroundFixture();
  const finish = barrier(),
    started = barrier();
  const original = agents.stopThread.bind(agents);
  vi.spyOn(agents, 'stopThread').mockImplementation(async (t) => {
    started.resolve();
    await finish.promise;
    await original(t);
  });
  const completed = vi.fn();
  const deleting = host.threads.remove(host.threadId).then(completed);
  await started.promise;
  try {
    expect(await children.unfinished()).toEqual([]);
    expect(await children.get(id)).toBeDefined();
    expect((await host.rows.get(host.threadId))?.deleting).toBe('delete');
    await expect(host.log.beginRun(host.threadId, randomUUID())).rejects.toThrow(/being deleted/);
    await expect(host.threads.withAgentAdmission(host.threadId, async () => undefined)).rejects.toThrow(
      /being deleted/,
    );
    expect(completed).not.toHaveBeenCalled();
  } finally {
    finish.resolve();
    await deleting;
  }
  expect(await children.get(id)).toBeUndefined();
  expect(await host.rows.get(host.threadId)).toBeUndefined();
}, 20000);

it('retains the parent and its session if a background agent cannot be stopped', async () => {
  const { children, id, agents } = await backgroundFixture();
  const file = (await host.rows.get(host.threadId))!.sessionPath!;
  vi.spyOn(agents, 'stopThread').mockRejectedValueOnce(new Error('abort failed'));
  await expect(host.threads.remove(host.threadId)).rejects.toThrow('abort failed');
  expect((await host.rows.get(host.threadId))?.deleting).toBeUndefined();
  expect((await children.unfinished()).map((row) => row.id)).toEqual([id]);
  expect(readFileSync(file, 'utf8')).toContain('check');
  await host.threads.remove(host.threadId);
  expect(await children.get(id)).toBeUndefined();
}, 20000);

it('finishes interrupted parent and child deletion before startup reconciliation', async () => {
  const { children, id } = await backgroundFixture();
  const row = (await host.rows.get(host.threadId))!;
  expect(await host.rows.beginDeletion(row, 'delete', removalFiles(row.id, [row.sessionPath!]))).toBe(true);
  await expect(host.threads.prepareRun(host.threadId, host.cwd)).rejects.toThrow('being deleted');
  await host.threads.onApplicationBootstrap();
  try {
    await host.threads.reconcile();
  } finally {
    host.threads.onModuleDestroy();
  }
  expect(await children.get(id)).toBeUndefined();
  expect(await host.rows.get(host.threadId)).toBeUndefined();
}, 20000);

it('refreshes statuses and removes other missing sessions even when one child cannot stop', async () => {
  const { children, id } = await backgroundFixture();
  await children.update(id, 0, { submissionId: '42' });
  const path = (await host.rows.get(host.threadId))!.sessionPath!;
  scanDisk(host, path);
  const child = await host.threads.fork(host.threadId);
  renameSync(path, join(host.dir, 'a-held'));
  renameSync(child.sessionPath!, join(host.dir, 'b-held'));
  const pushes = vi.spyOn(host.status, 'touchAll');
  const sweep = vi.spyOn(host.threads['worktrees'], 'sweep');
  await host.threads.reconcile();
  expect(await host.rows.get(host.threadId)).toBeDefined();
  expect(await host.rows.get(child.id)).toBeUndefined();
  await host.threads.reconcile();
  expect(pushes).toHaveBeenCalledTimes(2);
  expect(sweep).toHaveBeenCalledTimes(2);
  await children.update(id, 0, { status: 'stopped' });
  await host.threads.reconcile();
  expect(await host.rows.get(host.threadId)).toBeUndefined();
}, 20000);

it('admits a child report racing a deletion claim refused by SQLite', async () => {
  await importedConversation(host);
  const started = barrier(),
    finish = barrier();
  const original = host.rows.beginDeletion.bind(host.rows);
  vi.spyOn(host.rows, 'beginDeletion').mockImplementationOnce(async (row, reason) => {
    started.resolve();
    await finish.promise;
    return original(row, reason);
  });
  const deletion = expect(host.threads.remove(host.threadId)).rejects.toThrow(/run started/i);
  await started.promise;
  await host.log.beginRun(host.threadId, 'raced');
  const report = host.threads.withAgentAdmission(host.threadId, async () => 'delivered');
  finish.resolve();
  await deletion;
  await expect(report).resolves.toBe('delivered');
}, 20000);
