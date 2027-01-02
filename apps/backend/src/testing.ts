import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import type { NewRoom } from './db/rooms.repository';
import { DatabaseService } from './db/database.service';

export function testDirectory(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

// Vitest runs these callbacks in reverse order, after the suite's afterEach hooks.
export async function testDatabase(dataDir = testDirectory('pk-db-')) {
  const db = await DatabaseService.create({ dataDir });
  onTestFinished(() => db.onApplicationShutdown());
  return db;
}

export function testRoom(fields: Pick<NewRoom, 'id'> & Partial<NewRoom>): NewRoom {
  return {
    title: 'Personal',
    summary: '',
    repository: '',
    baseCommit: '',
    sourceThreadId: null,
    projectFolder: null,
    createdAt: 1,
    ...fields,
  };
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
