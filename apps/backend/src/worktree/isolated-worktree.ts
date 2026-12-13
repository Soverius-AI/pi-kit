import { createHash } from 'node:crypto';
import { type BigIntStats, type Dirent, lstatSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * What pi-kit knows about a worktree it made for a background agent, written when the worktree is created. Only a folder with this record
 * is removed when the agent goes; without it (a folder from before the record existed, or one found reused or edited, whose record is
 * dropped) the folder is the user's.
 */
export interface IsolatedOwnership {
  path: string;
  branch: string | null;
  projectCwd: string;
  /** The folder and its `.git` file as created (`folderIdentity`): a replacement at the same path, branch and commit differs. */
  identity: string;
  /** The commit it was created at. */
  head: string;
  /** What it held when its removal was first attempted: a retry removes that, or less (a removal that got half way). */
  checkpoint?: ContentsCheckpoint;
}

/**
 * The folder's files as the first removal attempt found them, ignored and untracked ones included, without listing them: every file
 * written since has a later change time (ctime, which nothing sets back). `tied` are the files at exactly `newest`, as a coarse clock gives
 * a file written right after the same time.
 */
export interface ContentsCheckpoint {
  /** The newest ctime (ns) of any file. */
  newest: string;
  tied: string[];
  /** The commit checked out then; null when git could not read it (the project was unavailable). */
  head: string | null;
}

export const ownershipKey = (path: string): string => 'worktree.isolated.' + pathKey(path);
/** The record of earlier versions, which did not know who made the folder. */
export const legacyDiscardKey = (path: string): string => 'worktree.discarding.' + pathKey(path);
const pathKey = (path: string) => createHash('sha256').update(path).digest('hex');

/** Device, inode and birth time of the folder and of git's pointer file in it. */
export function folderIdentity(path: string): string {
  return [path, join(path, '.git')]
    .map((file) => {
      const st = lstatSync(file, { bigint: true });
      return [st.dev, st.ino, st.birthtimeNs].join(':');
    })
    .join('/');
}

/** Records what the folder holds now. */
export async function checkpointOf(root: string, head: string | null): Promise<ContentsCheckpoint> {
  let newest = 0n;
  let tied: string[] = [];
  await scan(root, (file, stat) => {
    if (stat.ctimeNs > newest) {
      newest = stat.ctimeNs;
      tied = [];
    }
    if (stat.ctimeNs === newest) tied.push(entryKey(file, stat));
    return false;
  });
  return { newest: String(newest), tied, head };
}

/** The first file written or changed since the checkpoint; undefined when the folder holds what it did then, or less. */
export async function changedSince(root: string, checkpoint: ContentsCheckpoint): Promise<string | undefined> {
  const newest = BigInt(checkpoint.newest);
  const tied = new Set(checkpoint.tied);
  let changed: string | undefined;
  await scan(root, (file, stat) => {
    if (stat.ctimeNs > newest || (stat.ctimeNs === newest && !tied.has(entryKey(file, stat)))) changed = file;
    return changed !== undefined;
  });
  return changed;
}

const entryKey = (file: string, stat: BigIntStats): string =>
  createHash('sha256').update([file, stat.ino, stat.size, stat.mtimeNs].join('\0')).digest('hex').slice(0, 16);

const gone = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * Every entry but a directory (a removal changes the times of the directories it empties), without following links, until `visit` says
 * stop. The root's `.git` file is left out: `folderIdentity` covers it. A failure to read is thrown: what cannot be read is not known.
 */
async function scan(root: string, visit: (file: string, stat: BigIntStats) => boolean): Promise<void> {
  const pending = [''];
  while (pending.length > 0) {
    const dir = pending.pop() as string;
    let entries: Dirent[];
    try {
      entries = await readdir(join(root, dir), { withFileTypes: true });
    } catch (error) {
      if (gone(error)) continue;
      throw error;
    }
    for (const entry of entries) {
      const file = dir ? join(dir, entry.name) : entry.name;
      if (file === '.git') continue;
      if (entry.isDirectory()) {
        pending.push(file);
        continue;
      }
      let stat: BigIntStats;
      try {
        stat = await lstat(join(root, file), { bigint: true });
      } catch (error) {
        if (gone(error)) continue;
        throw error;
      }
      if (visit(file, stat)) return;
    }
  }
}
