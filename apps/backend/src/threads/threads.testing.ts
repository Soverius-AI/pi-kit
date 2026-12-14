import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import { DatabaseService } from '../db/database.service';
import { MetaRepository } from '../db/meta.repository';
import { ThreadsRepository } from '../db/threads.repository';

export async function setupThreadStore() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pk-threads-')));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  mkdirSync(project);
  const db = await DatabaseService.create({ dataDir: join(base, 'data') });
  onTestFinished(() => db.onApplicationShutdown());
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  return { base, project, db, rows: new ThreadsRepository(db), meta: new MetaRepository(db) };
}
