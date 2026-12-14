import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';

/** Only the first line is needed when opening. Persist a digest as well before
 * transferring ownership or removing a file across a process boundary. */
export interface SessionProof {
  id: string;
  size: number;
  digest: string;
}

export class SessionChanged extends ConflictException {
  constructor(path: string) {
    super(`The Pi session at ${path} changed. Its contents have been preserved. Check the file before retrying.`);
  }
}

/** Check the header without asking the SDK to open (and potentially initialize) a file. */
export function assertSessionIdentity(path: string, id: string): void {
  inspect(path, id, 'header');
}

export function sessionProof(path: string, id: string): SessionProof {
  return inspect(path, id, 'full');
}

/** A published copy can have new turns. Destructive operations require an exact match. */
export function verifySession(path: string, expected: SessionProof, allowAppend = false): void {
  const actual = inspect(path, expected.id, allowAppend ? expected.size : 'full');
  if (actual.size !== expected.size || actual.digest !== expected.digest) throw new SessionChanged(path);
}

function inspect(path: string, id: string, mode: 'full' | 'header' | number): SessionProof {
  const file = lstatSync(path, { bigint: true });
  if (!file.isFile()) throw new SessionChanged(path);
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (file.dev !== stat.dev || file.ino !== stat.ino) throw new SessionChanged(path);
    const length = mode === 'full' ? Number(stat.size) : mode === 'header' ? Math.min(65536, Number(stat.size)) : mode;
    if (!length || length > stat.size) throw new SessionChanged(path);
    const hash = createHash('sha256');
    const buf = Buffer.allocUnsafe(Math.min(65536, length));
    let offset = 0;
    while (offset < length) {
      const read = readSync(fd, buf, 0, Math.min(length - offset, buf.length), offset);
      if (!read) throw new SessionChanged(path);
      const chunk = buf.subarray(0, read);
      if (!offset) {
        const newline = chunk.indexOf(10);
        let header;
        try {
          header = JSON.parse(chunk.subarray(0, newline < 0 ? read : newline).toString('utf8'));
        } catch {
          throw new SessionChanged(path);
        }
        if (header?.type !== 'session' || header.id !== id) throw new SessionChanged(path);
        if (mode === 'header') break;
      }
      hash.update(chunk);
      offset += read;
    }
    const after = lstatSync(path, { bigint: true });
    if (
      stat.dev !== after.dev ||
      stat.ino !== after.ino ||
      (mode === 'full' && (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs))
    )
      throw new SessionChanged(path);
    return { id, size: length, digest: hash.digest('hex') };
  } finally {
    closeSync(fd);
  }
}
