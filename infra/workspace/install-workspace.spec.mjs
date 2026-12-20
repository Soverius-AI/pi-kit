import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const installer = fileURLToPath(new URL('./install-workspace.sh', import.meta.url));
for (const mode of ['running', 'discovered', 'service', 'foreground']) {
  test('CLI-only installation with ' + mode + ' host', { skip: process.platform === 'win32' }, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-kit-cli-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const executable = (name, script) =>
      writeFileSync(join(dir, name), '#!/bin/sh\nset -eu\n' + script, { mode: 0o700 });
    executable('uname', 'echo Linux');
    executable('systemctl', '[ "$MODE" = service ]');
    executable(
      'pi-kit',
      `
      case "$*" in
        'remote --help') echo 'pi-kit remote cloud connect' ;;
        'service status --json')
          # A discovered host that does not answer yet exits 1 (not 3) a few times before it is running.
          if [ "$MODE" = discovered ] && [ ! -f ready ]; then
            attempts=$(( $(cat status-attempts 2>/dev/null || echo 0) + 1 ))
            echo "$attempts" > status-attempts
            [ "$attempts" -lt 3 ] || touch ready
            exit 1
          fi
          [ "$MODE" = running ] || [ -f ready ] || exit 3
          if [ "$MODE" = foreground ] && [ ! -f starting ]; then
            touch starting; echo '{"status":{"state":"starting"}}'
          else
            touch running; echo '{"status":{"state":"running"}}'
          fi ;;
        'service install') echo service >> calls; touch ready ;;
        'serve') echo foreground >> calls; touch ready; while [ ! -f connected ]; do sleep 0.1; done ;;
        'remote cloud connect '*)
          [ "$3" = connect ] && [ "$4" = --url ] && [ "$5" = https://cloud.example ] || exit 1
          [ "$6" = --code-file ] && [ "$(cat "$7")" = fixture-code ] || exit 1
          [ -f running ] || exit 1
          echo connect >> calls; touch connected ;;
        *) exit 2 ;;
      esac
    `,
    );
    writeFileSync(join(dir, 'code'), 'fixture-code');
    const output = execFileSync('sh', [installer, 'https://cloud.example', 'headless'], {
      cwd: dir,
      timeout: 10000,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { PATH: dir + ':/usr/bin:/bin', MODE: mode, PI_KIT_SETUP_CODE_FILE: join(dir, 'code') },
    });
    assert.doesNotMatch(output, /fixture-code/);
    const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
    assert.deepEqual(calls, ['running', 'discovered'].includes(mode) ? ['connect'] : [mode, 'connect']);
    if (mode === 'discovered') assert.equal(readFileSync(join(dir, 'status-attempts'), 'utf8').trim(), '3');
  });
}
