import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BaseEvent, EventType } from '@ag-ui/client';
import { applyPatch, type Operation } from 'fast-json-patch';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, beforeEach, vi } from 'vitest';
import { DatabaseService } from '../db/database.service';
import { ThreadsRepository } from '../db/threads.repository';
import { EventLogRepository } from '../db/event-log.repository';
import { BgAgentRunner } from './bg-agent-runner';
import { BgAgentsRepository } from './bg-agents.repository';
import { BgAgentsService } from './bg-agents.service';
import type { ThreadHost } from './thread-host';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { type RunPolicy, RunPolicyScope } from '../pi/run-policy';

/**
 * What the `BgAgentsService` specs run on: the data folder of the running test, the folder its threads work in, its app database,
 * and the service with its runner. A spec reads them; `openDatabase` and `make` replace them, as a restart of the backend does.
 */
export let dir: string;
export let project: string;
export let database: DatabaseService;
export let agents: BgAgentsRepository;
export let service: BgAgentsService;
export let runner: BgAgentRunner;
/** What the service handed the parent thread, and the run policy each handoff ran under. */
export const delivered: { threadId: string; content: string; details: unknown }[] = [];
export const deliveredUnder: (RunPolicy | undefined)[] = [];
let deliveryFailures: { failed: number; left: number };

/** A faux pi-ai `Models` with scripted answers, and the model it serves as `provider/modelId`. */
export function faux(responses: Parameters<ReturnType<typeof fauxProvider>['setResponses']>[0]) {
  const models = createModels();
  const provider = fauxProvider();
  models.setProvider(provider.provider);
  provider.setResponses(responses);
  return { models, model: `${provider.getModel().provider}/${provider.getModel().id}`, provider };
}
export const until = async (
  check: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 15_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
/** The `pi.agent_live` content a client holds after `events`, as they come over the wire: a snapshot replaces it, a delta patches it. */
export const activityAfter = (events: BaseEvent[]): { docs: Record<string, Record<string, unknown>> } | undefined =>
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

/** Opens the app database of `dataDir` (the test's data folder again, unless another is given) for the next `make()`. */
export const openDatabase = async (dataDir = dir): Promise<void> => {
  dir = dataDir;
  database = await DatabaseService.create({ dataDir });
  agents = new BgAgentsRepository(database);
};
/** Builds the test's `service` on the open database, not yet opened; `threads` replaces parts of its thread host. */
export const make = (protection = ThreadProtectionTesting.bypass(), threads: Partial<ThreadHost> = {}): void => {
  const failures = (deliveryFailures = { failed: 0, left: 0 });
  runner = new BgAgentRunner(new EventLogRepository(database));
  service = new BgAgentsService(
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
      ...threads,
    },
    runner,
    protection,
  );
};

/** The parent cannot take the service's next `count` deliveries, as a session that fails to open behaves; `failed` counts the refusals. */
export const refuseDeliveries = (count: number) => {
  deliveryFailures.left = count;
  return deliveryFailures;
};
export const pendingDeliveries = async (): Promise<number> => {
  const count = await database.db
    .prepare('SELECT COUNT(*) AS n FROM agent_deliveries WHERE settled_at IS NULL')
    .get<{ n: number }>();
  if (!count) throw new Error('Missing delivery count');
  return count.n;
};

/** Gives every test of the calling spec a data folder, a database with its threads and a service of its own, and takes them away after it. */
export function useBgAgentsService(): void {
  beforeEach(async () => {
    project = mkdtempSync(join(tmpdir(), 'pk-bg-service-'));
    writeFileSync(join(project, 'README.md'), 'hello\n');
    await openDatabase(project);
    const threads = new ThreadsRepository(database);
    for (const id of ['t1', 't2', 'governed', 'protected', 'off'])
      await threads.insertDraft({ id, sessionPath: join(dir, id + '.jsonl'), cwd: dir });
    delivered.length = 0;
    deliveredUnder.length = 0;
    make();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await service.close();
    await database.onApplicationShutdown();
    rmSync(project, { recursive: true, force: true });
  });
}
