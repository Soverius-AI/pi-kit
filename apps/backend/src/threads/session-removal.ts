import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, linkSync, lstatSync, renameSync, unlinkSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RemovalFile } from '../db/threads.repository';
import { sessionProof, SessionChanged, verifySession } from '../pi/session-identity';
import { sessionFileGone, unavailableSession } from './session-presence';

/** Freeze the exact bytes covered by the user's request before stopping children.
 * A pending import has already been checked against its own journal. */
export function removalFiles(id: string, paths: readonly string[], removingWorktree = false): RemovalFile[] {
  const existing = [...new Set(paths)].filter((path) => lstatSync(path, { throwIfNoEntry: false }));
  return existing.map((path) => ({
    path,
    proof: sessionProof(path, id),
    ...(removingWorktree || existing.length > 1
      ? { held: join(dirname(path), '.pi-kit-removing-' + randomUUID()) }
      : {}),
  }));
}

type Trash = (path: string) => string;

/** A recorded rename can already have completed when recovery resumes. */
export async function removeSessions(files: readonly RemovalFile[], trash: Trash): Promise<void> {
  for (const { path, held, proof } of files) {
    if (held && lstatSync(held, { throwIfNoEntry: false })) {
      verifySession(held, proof);
      if (lstatSync(path, { throwIfNoEntry: false })) throw new SessionChanged(path);
      continue;
    }
    if (!lstatSync(path, { throwIfNoEntry: false })) {
      if (!(await sessionFileGone(path))) throw unavailableSession();
      continue;
    }
    verifySession(path, proof);
    if (held) renameSync(path, held);
    else if (trash(path) === 'missing' && !(await sessionFileGone(path))) throw unavailableSession();
  }
}

/** Until Git accepts, the original inode, including Pi's leaf timestamp, is
 * available under an unindexed name. Never overwrite a sync client's replacement. */
export function restoreSessions(files: readonly RemovalFile[]): void {
  for (const { path, held, proof } of files) {
    if (!held) continue;
    const stat = lstatSync(held, { throwIfNoEntry: false });
    if (!stat) continue;
    verifySession(held, proof);
    try {
      linkSync(held, path);
    } catch (error) {
      if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw error;
      copyFileSync(held, path, constants.COPYFILE_EXCL);
      utimesSync(path, stat.atime, stat.mtime);
    }
    unlinkSync(held);
  }
}

/** Only the committed cleanup record can retire a held file. */
export async function retireSessions(files: readonly RemovalFile[], trash: Trash): Promise<void> {
  for (const { held, proof } of files) {
    if (!held) continue;
    if (!lstatSync(held, { throwIfNoEntry: false })) {
      if (!(await sessionFileGone(held))) throw unavailableSession();
      continue;
    }
    verifySession(held, proof);
    trash(held);
  }
}
