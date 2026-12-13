import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionFileGone } from './session-presence';

/** Folders whose `readdir` fails with the given code. */
const failing = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const readdir = actual.readdir as (...args: unknown[]) => Promise<unknown>;
  return {
    ...actual,
    readdir: async (path: unknown, ...rest: unknown[]) => {
      const code = failing.get(String(path));
      if (code) throw Object.assign(new Error(`${code}: readdir '${String(path)}'`), { code });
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
  failing.clear();
  rmSync(root, { recursive: true, force: true });
});

describe('sessionFileGone', () => {
  it('is true only when the folder was listed and the file is not in it', async () => {
    expect(await sessionFileGone(file)).toBe(false);
    rmSync(file);
    expect(await sessionFileGone(file)).toBe(true);
  });

  it.each(['EACCES', 'EPERM', 'EIO', 'ETIMEDOUT'])('proves nothing when the folder fails with %s', async (code) => {
    rmSync(file);
    failing.set(folder, code);
    expect(await sessionFileGone(file)).toBe(false);
  });

  it('proves nothing when the folder itself is missing, as on a volume that is not mounted', async () => {
    rmSync(join(root, 'sessions'), { recursive: true });
    expect(await sessionFileGone(file)).toBe(false);
  });
});
