import { gunzipSync } from 'node:zlib';
import { MobileDevicesError } from './protocol.js';

export interface TarEntry {
  path: string;
  executable: boolean;
  data: Uint8Array;
}

export class TarReader {
  private static readonly BLOCK = 512;
  private static readonly FILE_TYPES = new Set(['0', '\0', '']);
  private readonly decoder = new TextDecoder();
  private offset = 0;
  private longPath: string | undefined;

  private constructor(private readonly archive: Uint8Array) {}

  static entries(gzipped: Uint8Array): TarEntry[] {
    let archive: Uint8Array;
    try {
      archive = gunzipSync(gzipped);
    } catch (cause) {
      throw new MobileDevicesError('failed', 'The package archive is not valid gzip.', { cause });
    }
    return new TarReader(archive).read();
  }

  private read(): TarEntry[] {
    const entries: TarEntry[] = [];
    while (this.offset + TarReader.BLOCK <= this.archive.length) {
      const header = this.archive.subarray(this.offset, this.offset + TarReader.BLOCK);
      if (header.every((byte) => byte === 0)) break;
      const size = this.octal(header, 124, 12);
      const type = this.text(header, 156, 1);
      const body = this.archive.subarray(this.offset + TarReader.BLOCK, this.offset + TarReader.BLOCK + size);
      if (body.length !== size) throw new MobileDevicesError('failed', 'The package archive is truncated.');
      this.offset += TarReader.BLOCK + Math.ceil(size / TarReader.BLOCK) * TarReader.BLOCK;
      if (type === 'x') this.longPath = this.paxPath(body) ?? this.longPath;
      else if (type === 'L') this.longPath = this.text(body, 0, body.length);
      else if (TarReader.FILE_TYPES.has(type)) {
        const prefix = this.text(header, 345, 155);
        const name = this.text(header, 0, 100);
        const path = this.longPath ?? (prefix ? `${prefix}/${name}` : name);
        this.longPath = undefined;
        entries.push({ path: this.safe(path), executable: (this.octal(header, 100, 8) & 0o111) !== 0, data: body });
      } else if (type !== 'g') this.longPath = undefined;
    }
    return entries;
  }

  private safe(path: string): string {
    const parts = path.split('/').filter((part) => part !== '' && part !== '.');
    if (path.startsWith('/') || path.includes('\\') || path.includes('\0') || parts.includes('..') || parts.length < 2)
      throw new MobileDevicesError('failed', `The package archive holds an unsafe path: ${path}`);
    return parts.slice(1).join('/');
  }

  private paxPath(body: Uint8Array): string | undefined {
    let cursor = 0;
    let found: string | undefined;
    while (cursor < body.length) {
      const space = body.indexOf(0x20, cursor);
      if (space === -1) break;
      const length = Number(this.decoder.decode(body.subarray(cursor, space)));
      if (!Number.isInteger(length) || length <= 0) break;
      const record = this.decoder.decode(body.subarray(space + 1, cursor + length - 1));
      const equals = record.indexOf('=');
      if (equals !== -1 && record.slice(0, equals) === 'path') found = record.slice(equals + 1);
      cursor += length;
    }
    return found;
  }

  private text(block: Uint8Array, start: number, length: number): string {
    const field = block.subarray(start, start + length);
    const end = field.indexOf(0);
    return this.decoder.decode(end === -1 ? field : field.subarray(0, end));
  }

  private octal(block: Uint8Array, start: number, length: number): number {
    const value = Number.parseInt(this.text(block, start, length).trim(), 8);
    return Number.isFinite(value) ? value : 0;
  }
}
