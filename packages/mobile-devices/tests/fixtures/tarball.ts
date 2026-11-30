import { gzipSync } from 'node:zlib';

export interface TarballFile {
  path: string;
  data: string | Uint8Array;
  mode?: number;
  type?: string;
}

export class Tarball {
  private static readonly BLOCK = 512;

  static pack(files: TarballFile[]): Uint8Array {
    const blocks: Buffer[] = [];
    for (const file of files) {
      const data = Buffer.from(file.data);
      const long = Buffer.byteLength(file.path) > 100;
      if (long) {
        const record = ` path=${file.path}\n`;
        let length = record.length + 1;
        while (String(length).length + record.length !== length) length = String(length).length + record.length;
        const pax = Buffer.from(`${length}${record}`);
        blocks.push(Tarball.header('PaxHeader', pax.length, 0o644, 'x'), Tarball.padded(pax));
      }
      blocks.push(Tarball.header(long ? 'package/long' : file.path, data.length, file.mode ?? 0o644, file.type ?? '0'));
      blocks.push(Tarball.padded(data));
    }
    blocks.push(Buffer.alloc(Tarball.BLOCK * 2));
    return gzipSync(Buffer.concat(blocks));
  }

  private static header(name: string, size: number, mode: number, type: string): Buffer {
    const header = Buffer.alloc(Tarball.BLOCK);
    header.write(name, 0, 100, 'utf8');
    header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
    header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(type, 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    return header;
  }

  private static padded(data: Buffer): Buffer {
    const padding = (Tarball.BLOCK - (data.length % Tarball.BLOCK)) % Tarball.BLOCK;
    return Buffer.concat([data, Buffer.alloc(padding)]);
  }
}
