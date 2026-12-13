import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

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
