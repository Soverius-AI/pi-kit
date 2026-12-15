import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudUsageConsent } from '@pi-kit/service-host';
import { expect, it, vi } from 'vitest';
import { DatabaseService } from '../db/database.service';
import { EventLogRepository } from '../db/event-log.repository';
import { CloudUsageSync } from './cloud-usage-sync';

it('shares only measured turns on the opted-in enrollment, never imported history or session contents', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pk-local-usage-'));
  const database = await DatabaseService.create({ dataDir });
  const host = { origin: 'https://cloud.example.test', id: randomUUID(), key: 'secret' };
  const link = { current: { host }, onChange: () => () => undefined };
  const log = new EventLogRepository(database);
  const sync = new CloudUsageSync({ dataDir }, link, log);
  const send = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', send);
  try {
    const path = join(dataDir, 'private.jsonl');
    const id = randomUUID();
    const run = randomUUID();
    const at = Date.now() - 10_000;
    await database.db
      .prepare(
        `INSERT INTO threads (id, session_path, cwd, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, path, dataDir, at, at);
    await database.db
      .prepare(
        `INSERT INTO runs (run_id,thread_id,status,started_at,ended_at)
      VALUES (?, ?, 'finished', ?, ?)`,
      )
      .run(run, id, at, at + 1000);
    const entry = (ms: number, role = 'assistant') =>
      JSON.stringify({
        type: 'message',
        timestamp: new Date(at + ms).toISOString(),
        message: {
          role,
          content: 'private prompt',
          provider: 'vendor',
          model: 'test',
          usage: { input: 10, output: 4, cacheRead: 2, cacheWrite: 1, cost: { total: 0.25 } },
        },
      });
    writeFileSync(path, [entry(-200), entry(0, 'user'), entry(5), entry(100), entry(2000), '{'].join('\n'));
    await sync.sync();
    expect(send).not.toHaveBeenCalled();
    cloudUsageConsent(dataDir, host, true);
    expect(cloudUsageConsent(dataDir, { ...host, origin: 'https://other.example.test' })).toBe(false);
    await sync.sync();
    await sync.sync();
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0];
    expect(url).toBe(`${host.origin}/api/remote/cloud/hosts/${host.id}/local-usage`);
    expect(JSON.parse(String(init.body))).toEqual([
      {
        operationId: run,
        day: new Date(at).toISOString().slice(0, 10),
        measurement: {
          lines: [
            {
              provider: 'vendor',
              model: 'test',
              requests: 2,
              input: 20,
              output: 8,
              cacheRead: 4,
              cacheWrite: 2,
              cost: 0.5,
            },
          ],
        },
      },
    ]);
    link.current.host = { ...host, id: randomUUID() };
    await sync.sync();
    cloudUsageConsent(dataDir, host, false);
    link.current.host = host;
    await sync.sync();
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    sync.onModuleDestroy();
    vi.unstubAllGlobals();
    await database.onApplicationShutdown();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
