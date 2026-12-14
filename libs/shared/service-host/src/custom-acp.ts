import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  acpProviderRegistry,
  CustomAcpAgentSchema,
  CustomAcpConfigSchema,
  type CustomAcpAgent,
} from '@pi-kit/protocol';

const file = (dataDir: string) => join(dataDir, 'acp-agents.json');
const agents = CustomAcpAgentSchema.array().max(100);

/** Only the local desktop writes launch definitions. Threads and HTTP clients refer to an opaque id. */
function readAgents(dataDir: string): CustomAcpAgent[] {
  try {
    return agents.parse(JSON.parse(readFileSync(file(dataDir), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Cannot read the local ACP configuration.', { cause: error });
  }
}

// A broken custom file must not disable the bundled provider list. Mutations still
// require a valid file, so an Add cannot silently overwrite a user's definitions.
export function customAcpAgents(dataDir: string): CustomAcpAgent[] {
  try {
    return readAgents(dataDir);
  } catch {
    console.warn('Cannot read acp-agents.json. Custom ACP agents are unavailable until the file is repaired.');
    return [];
  }
}

export function localAcpAgent(dataDir: string, id: string) {
  return (
    acpProviderRegistry.get(id) ??
    (id.startsWith('custom-') ? customAcpAgents(dataDir).find((agent) => agent.id === id) : undefined)
  );
}

export function changeCustomAcpAgent(dataDir: string, change: { add: unknown } | { remove: string }): CustomAcpAgent[] {
  let list = readAgents(dataDir);
  if ('add' in change) {
    const input = CustomAcpConfigSchema.parse(change.add);
    if (!isAbsolute(input.executable) && !/^[a-zA-Z0-9][\w.-]*$/.test(input.executable))
      throw new Error('Choose an absolute path or a command name.');
    if ([...acpProviderRegistry.list(), ...list].some((p) => p.name.toLowerCase() === input.name.toLowerCase()))
      throw new Error('An ACP agent already has that name.');
    list.push({ ...input, id: 'custom-' + randomUUID() });
  } else {
    list = list.filter((p) => p.id !== change.remove);
  }
  const target = file(dataDir);
  const temp = target + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(agents.parse(list), null, 2), { mode: 0o600, flag: 'wx' });
  renameSync(temp, target);
  return list;
}
