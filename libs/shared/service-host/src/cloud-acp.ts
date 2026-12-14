import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { acpProviderRegistry } from '@pi-kit/protocol';
import { customAcpAgents } from './custom-acp';

const file = (dir: string) => join(dir, 'cloud-acp.json');
/** Only desktop IPC can edit the allowlist. It belongs to one host enrollment. */
export function cloudAcpSelection(dir: string, host: string, selection?: unknown) {
  const agents = [...acpProviderRegistry.list(), ...customAcpAgents(dir)];
  let allowed: string[] = [];
  if (selection !== undefined) {
    if (
      !Array.isArray(selection) ||
      selection.length > agents.length ||
      !selection.every((id) => typeof id === 'string' && agents.some((a) => a.id === id))
    )
      throw new Error('Invalid agent selection.');
    allowed = selection;
    const tmp = file(dir) + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify({ host, allowed }), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file(dir));
  } else {
    try {
      const saved = JSON.parse(readFileSync(file(dir), 'utf8'));
      if (saved.host === host && Array.isArray(saved.allowed)) allowed = saved.allowed;
    } catch {
      /* Missing or unreadable local consent defaults to off. */
    }
  }
  return agents.map(({ id, name }) => ({ id, name, enabled: allowed.includes(id) }));
}
