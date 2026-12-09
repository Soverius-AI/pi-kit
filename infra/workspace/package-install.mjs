import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = dirname(fileURLToPath(import.meta.url));
const root = resolve(workspace, '../..');
const output = resolve(process.argv[2] ?? join(root, 'dist/apps/remote-client/browser/install'));
const stage = mkdtempSync(join(tmpdir(), 'pikit-workspace-release-'));
try {
  for (const [source, target] of [
    ['infra/runner/Dockerfile', 'Dockerfile'],
    ['infra/workspace/compose.yaml', 'compose.yaml'],
    ['dist/apps/backend/main.js', 'backend/main.js'],
    ['dist/apps/backend/assets', 'backend/assets'],
    ['dist/apps/backend/migrations', 'backend/migrations'],
    ['dist/apps/backend/natives', 'backend/natives'],
    ['dist/apps/backend/packages', 'backend/packages'],
    ['dist/apps/backend-runtime/assets', 'backend-runtime/assets'],
    ['dist/apps/remote-connector/main.cjs', 'remote-connector/main.cjs'],
    ['dist/apps/remote-connector/workspace.mjs', 'remote-connector/workspace.mjs'],
  ]) {
    const destination = join(stage, target);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(root, source), destination, { recursive: true });
  }
  mkdirSync(output, { recursive: true });
  const archive = join(output, `.workspace-${process.pid}.tgz`);
  try {
    const { error, status } = spawnSync('tar', ['-czf', archive, '-C', stage, '.'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
      stdio: 'inherit',
    });
    if (error || status !== 0) throw error ?? new Error('Could not package the workspace.');
    const checksum = createHash('sha256').update(readFileSync(archive)).digest('hex');
    renameSync(archive, join(output, `workspace-${checksum}.tgz`));
    const manifest = join(output, `.workspace-${process.pid}.sha256`);
    writeFileSync(manifest, checksum + '\n');
    renameSync(manifest, join(output, 'workspace.sha256'));
  } finally {
    rmSync(archive, { force: true });
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
