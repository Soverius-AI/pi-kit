import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { TransferCheckout } from './transfer-checkout';

it('matches a project inside a repository across HTTPS and SSH and distinguishes other projects at the same commit', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'pikit-transfer-checkout-'));
  const source = join(temp, 'source');
  const target = join(temp, 'target');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  try {
    mkdirSync(source);
    git(source, 'init', '--quiet');
    for (const project of ['client', 'server']) {
      const dir = join(source, project);
      mkdirSync(dir);
      writeFileSync(join(dir, 'README.md'), project);
    }
    git(source, 'add', '-A');
    git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
    git(temp, 'clone', '--quiet', source, target);
    git(source, 'config', 'remote.origin.url', 'https://example.invalid/team/mono.git');
    git(target, 'config', 'remote.origin.url', 'git@example.invalid:team/mono.git');

    const expected = await TransferCheckout.identify(join(source, 'client'));
    expect(expected).toBeDefined();
    expect(await TransferCheckout.identify(join(target, 'client'))).toEqual(expected);
    const wrong = await TransferCheckout.identify(join(target, 'server'));
    expect(wrong?.commit).toBe(expected?.commit);
    expect(wrong?.repository).not.toBe(expected?.repository);

    expect(await TransferCheckout.changes(join(target, 'client'))).toBe('clean');
    writeFileSync(join(target, 'local-change.txt'), 'uncommitted');
    expect(await TransferCheckout.identify(join(target, 'client'))).toEqual(expected);
    expect(await TransferCheckout.changes(join(target, 'client'))).toBe('dirty');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

it('knows neither an identity nor the changes of a folder that is no Git checkout with a network origin', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'pikit-transfer-checkout-'));
  try {
    expect(await TransferCheckout.identify(temp)).toBeUndefined();
    expect(await TransferCheckout.changes(temp)).toBeUndefined();
    execFileSync('git', ['init', '--quiet'], { cwd: temp });
    expect(await TransferCheckout.identify(temp)).toBeUndefined();
    expect(await TransferCheckout.changes(temp)).toBe('clean');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
