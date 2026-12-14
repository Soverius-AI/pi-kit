import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { FilesService } from './files.service';

it('previews indexed UTF-8 files, refusing hidden, ignored, oversized, binary and linked files', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'preview-')));
  const files = new FilesService();
  try {
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'nested/file name.ts'), '// 你好');
    writeFileSync(join(root, '.env'), 'TOKEN');
    writeFileSync(join(root, '.gitignore'), 'ignored.txt\n');
    writeFileSync(join(root, 'ignored.txt'), 'private');
    writeFileSync(join(root, 'binary'), Buffer.from([1, 0, 2]));
    writeFileSync(join(root, 'large'), Buffer.alloc(512 * 1024 + 1, 65));
    if (process.platform !== 'win32') symlinkSync(join(root, '.env'), join(root, 'linked'));
    await expect(files.preview(root, 'nested/file name.ts')).resolves.toEqual({ text: '// 你好' });
    for (const path of ['.env', 'ignored.txt', 'binary', 'large', 'linked', '../other', 'nested/../.env'])
      await expect(files.preview(root, path)).rejects.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
