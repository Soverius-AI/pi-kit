import { createHash } from 'node:crypto';

export class Digest {
  static sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  static uuid(parts: readonly unknown[]): string {
    const value = Digest.sha256(JSON.stringify(parts));
    return `${value.slice(0, 8)}-${value.slice(8, 12)}-5${value.slice(13, 16)}-8${value.slice(17, 20)}-${value.slice(20, 32)}`;
  }
}
