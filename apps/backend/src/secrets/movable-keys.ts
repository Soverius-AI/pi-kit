import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isProviderAccount, keyStorageOf } from '@pi-kit/protocol';

/**
 * The providers whose `auth.json` entry is an API key written out in full (not a command, not an environment variable) and carries nothing else that pi needs from the entry
 * (an `env` object: Cloudflare's account id): the keys "Move my existing keys into the keychain" may move.
 */
export function readMovableKeys(agentDir: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(agentDir, 'auth.json'), 'utf8'));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  return Object.entries(parsed as Record<string, unknown>)
    .filter(([provider, value]) => {
      const credential = value as { type?: unknown; key?: unknown; env?: unknown } | null;
      return (
        isProviderAccount(provider) &&
        credential?.type === 'api_key' &&
        typeof credential.key === 'string' &&
        keyStorageOf(credential.key) === 'auth.json' &&
        !credential.env
      );
    })
    .map(([provider]) => provider)
    .sort();
}
