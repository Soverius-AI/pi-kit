import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { beforeEach, onTestFinished, describe, expect, it } from 'vitest';
import { linuxAppUpdate, type LinuxAppUpdateSystem } from './linux-app-update';

import { macAppUpdate, type MacAppUpdateSystem } from './mac-app-update';

function scratch() {
  const parent = mkdtempSync(join(tmpdir(), 'app-update-test-'));
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
  return parent;
}

function linuxFixture() {
  const parent = scratch();
  const root = join(parent, 'custom name.AppImage');
  const archive = join(parent, 'download');
  const bytes = (version: string) => {
    const header = Buffer.alloc(20);
    header.write('7f454c46', 0, 'hex');
    header[4] = process.arch === 'ia32' || process.arch === 'arm' ? 1 : 2;
    header[5] = 1;
    header.write('414902', 8, 'hex');
    header.writeUInt16LE(({ x64: 62, arm64: 183, ia32: 3, arm: 40 } as Record<string, number>)[process.arch], 18);
    return Buffer.concat([header, Buffer.from(version)]);
  };
  writeFileSync(root, bytes('1.0.0'), { mode: 0o751 });
  writeFileSync(archive, bytes('2.0.0'));
  const commands: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
  const run: LinuxAppUpdateSystem['run'] = (file, args, env) => {
    commands.push({ file, args, env });
    return { stdout: readFileSync(file).subarray(20).toString(), stderr: '' };
  };
  const updater = (ops: Partial<LinuxAppUpdateSystem> = {}) => linuxAppUpdate(root, { run, ...ops });
  const version = (path = root) => readFileSync(path).subarray(20).toString();
  const stage = (ops?: Partial<LinuxAppUpdateSystem>) => updater(ops).stage(archive, '2.0.0');
  return { stage, parent, root, archive, bytes, commands, updater, version };
}

function macFixture() {
  const parent = scratch();
  const root = join(parent, 'pi-kit.app');
  const bundle = (path: string, version: string, identifier = 'dev.pi-kit') => {
    mkdirSync(join(path, 'Contents'), { recursive: true });
    writeFileSync(
      join(path, 'Contents', 'Info.plist'),
      JSON.stringify({ CFBundleIdentifier: identifier, CFBundleShortVersionString: version }),
    );
    writeFileSync(join(path, 'signed-bytes'), version);
  };
  bundle(root, '1.0.0');
  const commands: Array<{ file: string; args: string[] }> = [];
  let newVersion = '2.0.0';
  let newIdentifier = 'dev.pi-kit';
  let invalid = false;
  let requirement = 'identifier "dev.pi-kit" and anchor apple generic';
  let extraction: ((scratch: string) => void) | undefined;
  const run: MacAppUpdateSystem['run'] = (file, args) => {
    commands.push({ file, args });
    if (basename(file) === 'ditto') {
      const scratch = args[args.length - 1];
      if (extraction) extraction(scratch);
      else bundle(join(scratch, 'pi-kit.app'), newVersion, newIdentifier);
    }
    if (basename(file) === 'plutil')
      return { stdout: JSON.parse(readFileSync(args[args.length - 1], 'utf8'))[args[1]], stderr: '' };
    if (args[0] === '-d')
      return { stdout: '', stderr: requirement ? `Executable=...\ndesignated => ${requirement}\n` : '' };
    if (basename(file) === 'codesign' && args.includes('-R') && invalid) throw new Error('signature rejected');
    return { stdout: '', stderr: '' };
  };
  const updater = (ops: Partial<MacAppUpdateSystem> = {}) => macAppUpdate(root, { run, ...ops });
  const stage = (ops?: Partial<MacAppUpdateSystem>) => updater(ops).stage('/release.zip', '2.0.0');
  return {
    stage,
    root,
    parent,
    bundle,
    version: (path = root) => readFileSync(join(path, 'signed-bytes'), 'utf8'),
    updater,
    commands,
    badVersion: () => {
      newVersion = '9.0.0';
    },
    badIdentifier: () => {
      newIdentifier = 'other';
    },
    badSignature: () => {
      invalid = true;
    },
    noRequirement: () => {
      requirement = '';
    },
    extract: (fn: (scratch: string) => void) => {
      extraction = fn;
    },
  };
}

describe.each([
  {
    name: 'AppImage',
    setup: linuxFixture,
    busy: 'Another AppImage update',
    recovery: /rollback failed.*Recover the AppImage from/,
  },
  { name: 'macOS', setup: macFixture, busy: 'Another app update', recovery: /rollback failed.*Recover the app from/ },
])('$name update', ({ setup, busy, recovery }) => {
  it('excludes concurrent stages through cleanup without stealing stale locks', async () => {
    const { stage, root } = setup();
    const staged = await stage();
    await expect(stage()).rejects.toThrow('stale lock');
    staged.replace();
    await expect(stage()).rejects.toThrow(busy);
    staged.cleanup();
    expect(existsSync(`${root}.update-lock`)).toBe(false);
    const next = await stage();
    next.cleanup();
  });

  it.each([true, false])('handles a failed second rename when rollback succeeds = %s', async (canRestore) => {
    const f = setup();
    let renames = 0;
    const staged = await f.stage({
      rename(from, to) {
        if (++renames === 2) throw new Error('second rename failed');
        if (renames === 3 && !canRestore) throw new Error('disk failure');
        renameSync(from, to);
      },
    });
    expect(() => staged.replace()).toThrow(canRestore ? 'second rename failed' : recovery);
    expect(renames).toBe(3);
    if (canRestore) expect(existsSync(`${f.root}.update-lock`)).toBe(false);
    staged.cleanup();
    const previous = `${f.root}.previous`;
    expect(existsSync(previous)).toBe(!canRestore);
    if (canRestore) expect(f.updater().version()).toBe('1.0.0');
    else expect(f.version(previous)).toBe('1.0.0');
  });
});

describe('Linux AppImage updates (scratch files and fake commands only)', () => {
  let f: ReturnType<typeof linuxFixture>;
  beforeEach(() => {
    f = linuxFixture();
  });
  it('stages beside the original path, preserves executable mode and retains the old image', async () => {
    expect(f.updater().version()).toBe('1.0.0');
    const staged = await f.stage();
    expect(f.version()).toBe('1.0.0');
    const command = f.commands.at(-1)!;
    expect(command.file.startsWith(join(f.parent, '.pi-kit-update-'))).toBe(true);
    expect(command.args).toEqual(['-e', expect.stringContaining("'resources', 'package.json'"), '--', '--no-sandbox']);
    expect(command.env?.['ELECTRON_RUN_AS_NODE']).toBe('1');
    staged.replace();
    staged.cleanup();
    staged.cleanup();
    expect(f.version()).toBe('2.0.0');
    expect(f.version(`${f.root}.previous`)).toBe('1.0.0');
    expect(lstatSync(f.root).mode & 0o777).toBe(0o751);
    expect(existsSync(`${f.root}.update-lock`)).toBe(false);
    expect(readdirSync(f.parent).some((name) => name.startsWith('.pi-kit-update-'))).toBe(false);
    expect(() => staged.replace()).toThrow('no longer available');
  });

  it.each(['parent', 'image'] as const)('preflights %s permissions before executing any image', async (denied) => {
    const updater = f.updater({
      writable(path) {
        if (path === (denied === 'parent' ? f.parent : f.root)) throw new Error('denied');
      },
    });
    expect(() => updater.preflight()).toThrow(/needs write access.*no automatic sudo/);
    await expect(updater.stage(f.archive, '2.0.0')).rejects.toThrow('needs write access');
    expect(f.commands).toEqual([]);
    expect(existsSync(`${f.root}.update-lock`)).toBe(false);
  });

  it('detects an existing file without write permission bits even under root', () => {
    chmodSync(f.root, 0o555);
    expect(() => f.updater().preflight()).toThrow('needs write access');
  });

  it.each(['elf', 'architecture', 'version', 'symlink', 'short'] as const)(
    'rejects invalid %s before replacement and cleans scratch',
    async (failure) => {
      const bytes = f.bytes('2.0.0');
      if (failure === 'elf') bytes[8] = 0;
      if (failure === 'architecture') bytes.writeUInt16LE(0, 18);
      if (failure === 'version') writeFileSync(f.archive, f.bytes('9.0.0'));
      else if (failure === 'symlink') {
        rmSync(f.archive);
        symlinkSync(f.root, f.archive);
      } else writeFileSync(f.archive, failure === 'short' ? Buffer.from('ELF') : bytes);
      await expect(f.stage()).rejects.toThrow();
      expect(f.version()).toBe('1.0.0');
      expect(readdirSync(f.parent).sort()).toEqual(['custom name.AppImage', 'download']);
      if (failure !== 'version') expect(f.commands).toEqual([]);
    },
  );

  it('does not chown an image whose ownership already matches', async () => {
    const staged = await f.stage({
      chown() {
        throw new Error('unnecessary chown');
      },
    });
    staged.replace();
    staged.cleanup();
    expect(lstatSync(f.root).uid).toBe(process.getuid!());
    expect(lstatSync(f.root).gid).toBe(lstatSync(f.archive).gid);
  });

  it.runIf(process.getuid?.() === 0)('preserves user ownership when an elevated updater stages the image', async () => {
    chownSync(f.root, 12345, 12345);
    const staged = await f.stage();
    const scratch = f.commands.at(-1)!.file;
    expect(lstatSync(scratch).uid).toBe(12345);
    expect(lstatSync(scratch).gid).toBe(12345);
    staged.replace();
    staged.cleanup();
    expect(lstatSync(f.root).uid).toBe(12345);
    expect(lstatSync(f.root).gid).toBe(12345);
    expect(lstatSync(f.root).mode & 0o777).toBe(0o751);
  });

  it.runIf(process.getuid?.() === 0)(
    'fails staging before image execution if ownership cannot be preserved',
    async () => {
      chownSync(f.root, 12345, 12345);
      await expect(
        f.stage({
          chown() {
            throw new Error('permission denied');
          },
        }),
      ).rejects.toThrow(/Cannot preserve AppImage ownership.*no automatic sudo/);
      expect(f.commands).toEqual([]);
      expect(f.version()).toBe('1.0.0');
      expect(existsSync(`${f.root}.update-lock`)).toBe(false);
      expect(readdirSync(f.parent).some((name) => name.startsWith('.pi-kit-update-'))).toBe(false);
    },
  );

  it('rejects a symlink root', async () => {
    const alias = join(f.parent, 'alias.AppImage');
    symlinkSync(f.root, alias);
    await expect(linuxAppUpdate(alias).stage(f.archive, '2.0.0')).rejects.toThrow('non-symlink');
    expect(f.version()).toBe('1.0.0');
  });

  it('does not overwrite existing recovery files, including dangling symlinks', async () => {
    symlinkSync(join(f.parent, 'missing'), `${f.root}.previous`);
    const inode = lstatSync(`${f.root}.previous`).ino;
    const staged = await f.stage();
    staged.replace();
    staged.cleanup();
    expect(lstatSync(`${f.root}.previous`).ino).toBe(inode);
    const previous = readdirSync(f.parent).find((name) => name.startsWith('custom name.AppImage.previous-'))!;
    expect(f.version(join(f.parent, previous))).toBe('1.0.0');
  });

  it('supports rollback after restarting the new backend fails', async () => {
    const staged = await f.stage();
    staged.replace();
    staged.rollback!();
    staged.cleanup();
    expect(f.version()).toBe('1.0.0');
    expect(f.version(`${f.root}.failed`)).toBe('2.0.0');
  });

  it('rejects an install changed during staging without overwriting it', async () => {
    const staged = await f.stage();
    writeFileSync(f.root, f.bytes('1.0.0-modified'));
    expect(() => staged.replace()).toThrow('changed while');
    expect(f.version()).toBe('1.0.0-modified');
    expect(existsSync(`${f.root}.update-lock`)).toBe(false);
  });

  it('revalidates the staged image immediately before replacement', async () => {
    const staged = await f.stage();
    writeFileSync(f.commands.at(-1)!.file, f.bytes('9.0.0'));
    expect(() => staged.replace()).toThrow('version does not match');
    expect(f.version()).toBe('1.0.0');
  });

  it('refuses rollback over an independently replaced image', async () => {
    const staged = await f.stage();
    staged.replace();
    renameSync(f.root, join(f.parent, 'other'));
    writeFileSync(f.root, f.bytes('3.0.0'));
    expect(() => staged.rollback!()).toThrow('changed after');
    staged.cleanup();
    expect(f.version()).toBe('3.0.0');
  });
});

describe('headless macOS app replacement (scratch bundles and fake Apple tools only)', () => {
  let f: ReturnType<typeof macFixture>;
  beforeEach(() => {
    f = macFixture();
  });
  it('validates before mutation, preserves bundle bytes and retains previous installs through cleanup', async () => {
    expect(f.updater().version()).toBe('1.0.0');
    const staged = await f.stage();
    expect(f.updater().version()).toBe('1.0.0');
    expect(f.commands).toContainEqual({
      file: '/usr/bin/codesign',
      args: [
        '--verify',
        '--deep',
        '--strict',
        '-R',
        'identifier "dev.pi-kit" and anchor apple generic',
        expect.any(String),
      ],
    });
    staged.replace();
    staged.cleanup();
    staged.cleanup();
    expect(f.updater().version()).toBe('2.0.0');
    expect(readFileSync(join(f.root, 'signed-bytes'), 'utf8')).toBe('2.0.0');
    expect(readFileSync(join(`${f.root}.previous`, 'signed-bytes'), 'utf8')).toBe('1.0.0');
    expect(() => staged.replace()).toThrow('no longer available');
  });

  it.each(['badVersion', 'badIdentifier', 'badSignature', 'noRequirement'] as const)(
    'rejects %s without touching the install or leaking scratch',
    async (failure) => {
      f[failure]();
      await expect(f.stage()).rejects.toThrow();
      expect(f.updater().version()).toBe('1.0.0');
      expect(readdirSync(f.parent)).toEqual(['pi-kit.app']);
    },
  );

  it('can restore the retained app after a new service fails to start', async () => {
    const staged = await f.stage();
    staged.replace();
    expect(f.updater().version()).toBe('2.0.0');
    staged.rollback!();
    staged.cleanup();
    expect(f.updater().version()).toBe('1.0.0');
    const failed = readdirSync(f.parent).find((name) => name.startsWith('pi-kit.app.failed-'))!;
    expect(readFileSync(join(f.parent, failed, 'signed-bytes'), 'utf8')).toBe('2.0.0');
  });

  it('rejects unwritable parents before extraction', async () => {
    await expect(
      f.stage({
        writable() {
          throw new Error('not writable');
        },
      }),
    ).rejects.toThrow('not writable');
    expect(f.commands).toEqual([]);
  });

  it('rejects translocated locations and symlink install targets', async () => {
    await expect(macAppUpdate('/Volumes/installer/pi-kit.app').stage('/release.zip', '2.0.0')).rejects.toThrow(
      'temporary location',
    );
    const alias = join(f.parent, 'alias.app');
    symlinkSync(f.root, alias);
    await expect(macAppUpdate(alias).stage('/release.zip', '2.0.0')).rejects.toThrow('non-symlink');
  });

  it('rejects a symlink staged bundle without deleting its target', async () => {
    f.extract((scratch) => symlinkSync(f.root, join(scratch, 'pi-kit.app')));
    await expect(f.stage()).rejects.toThrow('non-symlink');
    expect(f.updater().version()).toBe('1.0.0');
  });

  it('revalidates staged signatures and rejects a changed install before renaming', async () => {
    const staged = await f.stage();
    f.badSignature();
    expect(() => staged.replace()).toThrow('signature rejected');
    staged.cleanup();
    expect(f.updater().version()).toBe('1.0.0');
  });

  it('releases the lock after validation or replacement failure', async () => {
    f.badSignature();
    await expect(f.stage()).rejects.toThrow('signature rejected');
    expect(existsSync(`${f.root}.update-lock`)).toBe(false);
    const g = macFixture();
    const staged = await g.stage({
      rename() {
        throw new Error('rename failed');
      },
    });
    expect(() => staged.replace()).toThrow('rename failed');
    expect(existsSync(`${g.root}.update-lock`)).toBe(false);
    expect(g.updater().version()).toBe('1.0.0');
  });

  it('does not overwrite an earlier previous bundle', async () => {
    f.bundle(`${f.root}.previous`, '0.9.0');
    const previousInode = lstatSync(`${f.root}.previous`).ino;
    const staged = await f.stage();
    staged.replace();
    staged.cleanup();
    expect(lstatSync(`${f.root}.previous`).ino).toBe(previousInode);
    expect(readFileSync(join(`${f.root}.previous`, 'signed-bytes'), 'utf8')).toBe('0.9.0');
  });
});
