import { mkdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { testDirectory } from '../testing';
import { copyScriptFiles, detectSetupScript, safeCopyPath } from './setup-scripts';

const has =
  (...files: string[]) =>
  (file: string) =>
    files.includes(file);

describe('the script a lockfile suggests', () => {
  it.each([
    ['pnpm-lock.yaml', 'pnpm', 'pnpm install --frozen-lockfile'],
    ['bun.lock', 'bun', 'bun install'],
    ['bun.lockb', 'bun', 'bun install'],
    ['yarn.lock', 'yarn', 'yarn install --immutable'],
    ['package-lock.json', 'npm', 'npm ci'],
  ])('suggests %s installs with %s', (file, name, command) => {
    expect(detectSetupScript(has(file))).toEqual({ id: name, name, command });
  });

  it('suggests nothing without one of them', () => {
    expect(detectSetupScript(has('package.json', 'Cargo.lock', 'poetry.lock'))).toBeUndefined();
    expect(detectSetupScript(has())).toBeUndefined();
  });

  it('takes the first of pnpm, bun, yarn, npm when a folder has several', () => {
    expect(detectSetupScript(has('package-lock.json', 'pnpm-lock.yaml'))?.name).toBe('pnpm');
    expect(detectSetupScript(has('package-lock.json', 'yarn.lock'))?.name).toBe('yarn');
    expect(detectSetupScript(has('yarn.lock', 'bun.lockb'))?.name).toBe('bun');
  });
});

describe('the files a script copies', () => {
  let from: string;
  let to: string;
  beforeEach(() => {
    const base = realpathSync(testDirectory('pk-copy-'));
    from = join(base, 'from');
    to = join(base, 'to');
    mkdirSync(join(from, 'config'), { recursive: true });
    mkdirSync(to);
    writeFileSync(join(from, '.env.local'), 'KEY=1\n');
    writeFileSync(join(from, 'config', 'dev.json'), '{}');
  });

  it('accepts only relative paths inside the project', () => {
    expect(safeCopyPath('.env.local')).toBe('.env.local');
    expect(safeCopyPath('config/dev.json')).toBe('config/dev.json');
    expect(safeCopyPath('../secret')).toBeUndefined();
    expect(safeCopyPath('/etc/passwd')).toBeUndefined();
    expect(safeCopyPath('..')).toBeUndefined();
    expect(safeCopyPath('.')).toBeUndefined();
  });

  it('copies the files that exist, with their folders, and skips the rest', () => {
    const copied = copyScriptFiles(
      { id: 'x', name: 'X', command: '', copy: ['.env.local', 'config/dev.json', 'missing.txt', '../escape'] },
      from,
      to,
    );
    expect(copied).toEqual(['.env.local', 'config/dev.json']);
    expect(readFileSync(join(to, '.env.local'), 'utf8')).toBe('KEY=1\n');
    expect(existsSync(join(to, 'config', 'dev.json'))).toBe(true);
    expect(existsSync(join(to, 'missing.txt'))).toBe(false);
  });
});
