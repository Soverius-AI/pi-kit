import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, vi } from 'vitest';
import { createSession } from '../pi/session-files';
import { SessionIndex } from '../pi/session-index';
import { type EngineHost, piHarness } from '../agui/testing/engine-host.testing';
import { provider, scriptedModel } from '../agui/testing/scripted-model.testing';

/** One Freehand turn with a tool card, handed over to Pi. Returns the imported session file. */
export async function importedConversation(host: EngineHost) {
  await scriptedModel(host.dir);
  host.threadId = (await host.createFreehand()).id;
  await host.run('check', provider);
  const target = await host.threads.patch(host.threadId, { harness: piHarness });
  expect((await host.rows.engineDisplay(host.threadId)).size).toBe(1);
  if (!target.sessionPath) throw new Error('Pi did not create an imported session file.');
  return target.sessionPath;
}

/** Let reconciliation find the session files on disk, in the session root that holds `path`. */
export function scanDisk(host: EngineHost, path: string) {
  const index = new SessionIndex(() => dirname(dirname(path)));
  vi.spyOn(host.pi, 'scanSessions').mockImplementation(() => index.scan() as never);
}

/** Fail the commit of a switch to Pi once the import is `published`, then restart the engines. */
export async function failImportCommit(host: EngineHost, published: () => boolean) {
  const exec = host.db.db.exec.bind(host.db.db);
  const spy = vi.spyOn(host.db.db, 'exec').mockImplementation(async (sql) => {
    if (sql === 'COMMIT' && published()) throw new Error('injected late COMMIT failure');
    return exec(sql);
  });
  try {
    await expect(host.threads.patch(host.threadId, { harness: piHarness })).rejects.toThrow(
      'injected late COMMIT failure',
    );
  } finally {
    spy.mockRestore();
  }
  await host.runner.onModuleDestroy();
  await host.start();
}

/** A first Pi import of a Freehand turn that was published before its commit failed. Returns the published file. */
export async function failedFirstImport(host: EngineHost) {
  await scriptedModel(host.dir);
  host.threadId = (await host.createFreehand()).id;
  await host.run('check', provider);
  const sessions = dirname((await createSession(host.cwd, host.threadId)).path);
  mkdirSync(sessions, { recursive: true });
  const files = () => readdirSync(sessions).filter((f) => f.endsWith('.jsonl'));
  await failImportCommit(host, () => files().length === 1);
  const path = join(sessions, files()[0]);
  expect(await host.rows.pendingImport(host.threadId)).toMatchObject({ path });
  scanDisk(host, path);
  return path;
}
