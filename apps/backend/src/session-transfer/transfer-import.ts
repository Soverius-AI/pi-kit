import { existsSync } from 'node:fs';
import { link, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { loadPi } from '../pi/load-pi';
import {
  importHistory,
  type ImportedMessage,
  type NewPiSession,
  readSession,
  TRANSFER_FILE_PREFIX,
} from '../pi/session-files';

export class TransferImport {
  static async publish(
    id: string,
    cwd: string,
    title: string,
    messages: readonly ImportedMessage[],
    origin: Record<string, unknown> & { fingerprint: string },
  ): Promise<NewPiSession> {
    const pi = await loadPi();
    const dir = pi.SessionManager.create(cwd).getSessionDir();
    const path = join(dir, `${TRANSFER_FILE_PREFIX}${id}.jsonl`);
    if (!existsSync(path)) {
      await mkdir(dir, { recursive: true });
      const staging = await mkdtemp(join(dir, '.cloud-transfer-'));
      try {
        const session = await importHistory(cwd, title, messages, origin, staging, id);
        try {
          await link(session.path, path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
    const saved = await readSession(path);
    const agrees = saved.entries.some((entry) => {
      const data = entry['data'];
      return (
        entry.type === 'custom' &&
        entry['customType'] === 'pi-kit.import' &&
        data &&
        typeof data === 'object' &&
        'fingerprint' in data &&
        data.fingerprint === origin.fingerprint
      );
    });
    if (saved.id !== id || saved.cwd !== cwd || !agrees) throw new Error('The transfer ID belongs to another copy.');
    return { id, path, cwd };
  }
}
