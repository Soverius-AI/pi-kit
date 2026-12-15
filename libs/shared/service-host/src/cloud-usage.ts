import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Consent belongs to one enrollment on one relay. Only the desktop main process writes it. */
export function cloudUsageConsent(dir: string, link: { id: string; origin: string }, enabled?: boolean): boolean {
  const file = join(dir, 'cloud-usage.json');
  if (enabled !== undefined) {
    const tmp = file + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify({ host: link.id, origin: link.origin, enabled }), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
    return enabled;
  }
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    return saved.host === link.id && saved.origin === link.origin && saved.enabled === true;
  } catch {
    return false;
  }
}
