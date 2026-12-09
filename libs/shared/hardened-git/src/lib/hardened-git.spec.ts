import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HardenedGit } from './hardened-git';

type GitCall = { argv: string[]; cwd: string; env: Record<string, string> };

class GitShim {
  static readonly hostInjected = ['__CF_USER_TEXT_ENCODING'];
  static readonly source = [
    `#!${process.execPath}`,
    `const fs = require('node:fs');`,
    `const path = require('node:path');`,
    `const call = { argv: process.argv.slice(2), cwd: process.cwd(), env: process.env };`,
    `fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify(call) + '\\n');`,
    `if (call.argv.includes('rev-parse')) process.stdout.write('${'a'.repeat(40)}\\n');`,
    `if (call.argv.includes('fetch')) process.exitCode = Number(process.env.FETCH_EXIT ?? 0);`,
    ``,
  ].join('\n');

  private constructor(readonly directory: string) {}

  static async install(): Promise<GitShim> {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'pikit-hardened-git-')));
    await writeFile(join(directory, 'git'), GitShim.source, { mode: 0o755 });
    return new GitShim(directory);
  }

  async calls(): Promise<GitCall[]> {
    const text = await readFile(join(this.directory, 'calls.jsonl'), 'utf8');
    return text
      .split('\n')
      .filter((line) => line)
      .map((line) => JSON.parse(line) as GitCall)
      .map((call) => ({
        ...call,
        env: Object.fromEntries(Object.entries(call.env).filter(([name]) => !GitShim.hostInjected.includes(name))),
      }));
  }

  remove(): Promise<void> {
    return rm(this.directory, { recursive: true, force: true });
  }
}

describe('HardenedGit', () => {
  const closed = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  let shim: GitShim;

  beforeEach(async () => {
    shim = await GitShim.install();
  });

  afterEach(() => shim.remove());

  it('allows only the chosen transport and gives git a closed environment', async () => {
    const git = new HardenedGit({ protocol: 'https', cwd: shim.directory, env: { PATH: shim.directory } });
    expect(await git.run('rev-parse', 'HEAD')).toEqual({ stdout: 'a'.repeat(40) + '\n', stderr: '' });
    expect(await shim.calls()).toEqual([
      {
        argv: [
          '-c',
          'protocol.allow=never',
          '-c',
          'protocol.https.allow=always',
          '-c',
          'http.followRedirects=false',
          'rev-parse',
          'HEAD',
        ],
        cwd: shim.directory,
        env: { PATH: shim.directory, ...closed },
      },
    ]);
  });

  it('puts the extra configuration after its own and lets the caller replace a variable', async () => {
    const git = new HardenedGit({
      protocol: 'http',
      cwd: shim.directory,
      config: ['-c', 'core.symlinks=false'],
      env: { PATH: shim.directory, GIT_CONFIG_GLOBAL: 'NUL', GIT_LFS_SKIP_SMUDGE: '1' },
    });
    await git.run('clone', '--', 'http://127.0.0.1:1/repo.git', 'target');
    const [call] = await shim.calls();
    expect(call.argv).toEqual([
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.http.allow=always',
      '-c',
      'http.followRedirects=false',
      '-c',
      'core.symlinks=false',
      'clone',
      '--',
      'http://127.0.0.1:1/repo.git',
      'target',
    ]);
    expect(call.env).toEqual({ ...closed, PATH: shim.directory, GIT_CONFIG_GLOBAL: 'NUL', GIT_LFS_SKIP_SMUDGE: '1' });
  });

  it('checks out one pinned commit with init, a shallow fetch and a detached checkout', async () => {
    const git = new HardenedGit({ protocol: 'https', cwd: shim.directory, env: { PATH: shim.directory } });
    await git.checkoutCommit('https://github.com/acme/widgets', 'b'.repeat(40));
    expect((await shim.calls()).map((call) => call.argv.slice(6))).toEqual([
      ['init', '--template='],
      ['fetch', '--depth=1', 'https://github.com/acme/widgets', 'b'.repeat(40)],
      ['checkout', '--detach', 'b'.repeat(40)],
    ]);
  });

  it('stops at the first git command that fails', async () => {
    const git = new HardenedGit({
      protocol: 'https',
      cwd: shim.directory,
      env: { PATH: shim.directory, FETCH_EXIT: '128' },
    });
    await expect(git.checkoutCommit('https://github.com/acme/widgets', 'b'.repeat(40))).rejects.toMatchObject({
      code: 128,
    });
    expect((await shim.calls()).map((call) => call.argv[6])).toEqual(['init', 'fetch']);
  });
});
