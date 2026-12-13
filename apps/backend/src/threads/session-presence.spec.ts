import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionFileGone } from './session-files';

/** Override a folder's listing or make readdir fail with a filesystem error code. */
const listings = vi.hoisted(() => new Map<string, string[] | string>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const readdir = actual.readdir as (...args: unknown[]) => Promise<unknown>;
  return {
    ...actual,
    readdir: async (path: unknown, ...rest: unknown[]) => {
      const result = listings.get(String(path));
      if (Array.isArray(result)) return result;
      if (result) throw Object.assign(new Error(`${result}: readdir '${String(path)}'`), { code: result });
      return await readdir(path, ...rest);
    },
  };
});

let root: string;
let folder: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pk-presence-'));
  folder = join(root, 'sessions', '--project--');
  mkdirSync(folder, { recursive: true });
  file = join(folder, 'session.jsonl');
  writeFileSync(file, '{}\n');
});
afterEach(() => {
  listings.clear();
  rmSync(root, { recursive: true, force: true });
});

describe('sessionFileGone', () => {
  it('is true only when the folder was listed and the file is not in it', async () => {
    expect(await sessionFileGone(file)).toBe(false);
    rmSync(file);
    expect(await sessionFileGone(file)).toBe(true);
  });

  it('keeps a file that a stale directory listing omitted', async () => {
    listings.set(folder, []);
    expect(await sessionFileGone(file)).toBe(false);
  });

  it.each(['EACCES', 'EPERM', 'EIO', 'ETIMEDOUT'])('proves nothing when the folder fails with %s', async (code) => {
    rmSync(file);
    listings.set(folder, code);
    expect(await sessionFileGone(file)).toBe(false);
  });

  it('proves nothing when the folder itself is missing, as on a volume that is not mounted', async () => {
    rmSync(join(root, 'sessions'), { recursive: true });
    expect(await sessionFileGone(file)).toBe(false);
  });
});
