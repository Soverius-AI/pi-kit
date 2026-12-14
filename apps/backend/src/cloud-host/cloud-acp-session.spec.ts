import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { RunPolicyScope } from '../pi/run-policy';
import { CloudAcpSession } from './cloud-acp-session';

it('binds Cloud prompts to the original agent, folder and live enrollment', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cloud-acp-test-')));
  const send = (id = 'one', agent = 'claude', cwd = dir) => CloudAcpSession.require(dir, id, cwd, agent);
  let host: string | undefined = 'host';
  try {
    expect(() => CloudAcpSession.bind(dir, 'one', dir, 'claude')).toThrow();
    RunPolicyScope.run({ keys: {}, cloudAgent: () => host }, () => {
      CloudAcpSession.bind(dir, 'one', dir, 'claude');
      send();
      expect(() => send('other')).toThrow();
      expect(() => send('one', 'codex')).toThrow();
      expect(() => send('one', 'claude', tmpdir())).toThrow();
      host = 'other';
      expect(() => send()).toThrow();
      host = undefined;
      expect(() => send()).toThrow();
    });
    expect(() => send()).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
