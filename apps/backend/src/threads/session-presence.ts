import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { ConflictException } from '@nestjs/common';
import type { ThreadRow } from '../db/threads.repository';

export function unavailableSession(): ConflictException {
  return new ConflictException('The Pi session folder is unavailable. Reconnect it and try again.');
}

/** When a delete includes a git worktree, git can still refuse after the session
 * has been trashed. Keep a rollback copy only for the duration of that operation. */
export function sessionRollback(path: string): (() => void) | undefined {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return;
  if (!file.isFile()) throw unavailableSession();
  const bytes = readFileSync(path);
  return () => {
    // A CLI or sync client might have put a new file here. Never replace it.
    try {
      writeFileSync(path, bytes, { flag: 'wx', mode: file.mode & 0o777 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  };
}

/** Pi allocates a path for a draft before writing its first file. */
export function hasPersistedSession(row: ThreadRow): boolean {
  return (
    row.piFileWritten === true ||
    row.origin === 'cli' ||
    row.leafMtime != null ||
    (row.piHistoryCount ?? 0) > 0 ||
    (!!row.sessionPath && (row.messageCount > 0 || row.logMtime != null || row.forkCountAt != null))
  );
}

/** False requires confirmed absence. An offline folder or a replaced file is a conflict. */
export async function sessionFilePresent(path: string): Promise<boolean> {
  try {
    if ((await lstat(path)).isFile()) return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && (await sessionFileGone(path))) return false;
  }
  throw unavailableSession();
}

/**
 * Whether a session file is known to be gone: its folder was listed and the file is not in it. A folder that cannot be
 * listed (no access, an I/O error, a volume that is not mounted) proves nothing, and a thread's rows are deleted only on proof.
 */
export async function sessionFileGone(path: string): Promise<boolean> {
  let names: string[];
  try {
    names = await readdir(dirname(path));
  } catch {
    return false;
  }
  if (names.includes(basename(path))) return false;
  // The actual lookup may still succeed after a rename on a case-insensitive volume.
  try {
    await lstat(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}
