import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Remove one connection, not model files or unrelated providers. Refuse malformed configuration. */
export function removeConfiguredProvider(agentDir: string, provider: string): unknown {
  const path = join(agentDir, 'models.json');
  if (!existsSync(path)) return undefined;
  const file = JSON.parse(readFileSync(path, 'utf8')) as { providers?: Record<string, Record<string, unknown>> };
  if (
    !file ||
    typeof file !== 'object' ||
    Array.isArray(file) ||
    (file.providers !== undefined &&
      (!file.providers || typeof file.providers !== 'object' || Array.isArray(file.providers)))
  ) {
    throw new Error('models.json is not a valid configuration. Fix it before removing a provider.');
  }
  if (!file.providers || !Object.hasOwn(file.providers, provider)) return undefined;
  const apiKey = file.providers[provider]?.['apiKey'];
  delete file.providers[provider];
  const mode = statSync(path).mode & 0o777;
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { mode });
  chmodSync(temp, mode);
  renameSync(temp, path);
  return apiKey;
}
