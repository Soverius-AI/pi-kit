import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { TarReader } from '../lib/tar-reader.js';
import { Tarball } from './fixtures/tarball.js';

test('files are read without the leading package folder, with their executable bit', () => {
  const entries = TarReader.entries(
    Tarball.pack([
      { path: 'package/package.json', data: '{"name":"demo"}' },
      { path: 'package/bin/tool', data: 'binary', mode: 0o755 },
      { path: 'package/dist/', data: '', type: '5' },
      { path: 'package/dist/index.js', data: 'export {};' },
    ]),
  );
  assert.deepEqual(
    entries.map((entry) => [entry.path, entry.executable, Buffer.from(entry.data).toString()]),
    [
      ['package.json', false, '{"name":"demo"}'],
      ['bin/tool', true, 'binary'],
      ['dist/index.js', false, 'export {};'],
    ],
  );
});

test('a long path comes from its extended header', () => {
  const long = `package/${'deep/'.repeat(30)}file.txt`;
  const entries = TarReader.entries(
    Tarball.pack([
      { path: long, data: 'x' },
      { path: 'package/next.txt', data: 'y' },
    ]),
  );
  assert.deepEqual(
    entries.map((entry) => entry.path),
    [long.slice('package/'.length), 'next.txt'],
  );
});

test('paths that leave the package are refused', () => {
  for (const path of ['package/../../evil', '/etc/passwd', 'package/a\\b', 'toplevel'])
    assert.throws(() => TarReader.entries(Tarball.pack([{ path, data: 'x' }])), { code: 'failed' }, path);
});

test('links are skipped', () => {
  const entries = TarReader.entries(
    Tarball.pack([
      { path: 'package/link', data: '', type: '2' },
      { path: 'package/real', data: 'x' },
    ]),
  );
  assert.deepEqual(
    entries.map((entry) => entry.path),
    ['real'],
  );
});

test('a broken archive is an error', () => {
  assert.throws(() => TarReader.entries(Uint8Array.from([1, 2, 3])), { code: 'failed' });
  const header = Buffer.alloc(512);
  header.write('package/file', 0);
  header.write('00000001000\0', 124, 'ascii');
  header.write('0', 156, 'ascii');
  assert.throws(() => TarReader.entries(gzipSync(header)), { code: 'failed' });
});
