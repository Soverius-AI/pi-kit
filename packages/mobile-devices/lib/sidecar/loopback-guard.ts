import type { IncomingMessage, Server } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { MobileDevicesError } from '../protocol.js';

export class LoopbackGuard {
  static readonly HOST = '127.0.0.1';
  private static installed = false;

  static install(): void {
    if (LoopbackGuard.installed) return;
    LoopbackGuard.installed = true;
    const listen = net.Server.prototype.listen;
    net.Server.prototype.listen = function (this: net.Server, ...values: unknown[]) {
      return Reflect.apply(listen, this, LoopbackGuard.rewrite(values)) as net.Server;
    } as typeof listen;
  }

  static rewrite(values: unknown[]): unknown[] {
    const [first, ...rest] = values;
    const callback = values.find((value) => typeof value === 'function');
    const loopback = (port: unknown): unknown[] => [
      { port, host: LoopbackGuard.HOST },
      ...(callback ? [callback] : []),
    ];
    if (first === undefined || first === null || typeof first === 'function') return loopback(0);
    if (typeof first === 'number') return loopback(first);
    if (typeof first === 'string') return /^\s*\d+\s*$/.test(first) ? loopback(Number(first)) : values;
    if (typeof first !== 'object') return values;
    if ('path' in first || 'fd' in first || 'handle' in first || '_handle' in first) return values;
    return [{ port: (first as { port?: unknown }).port ?? 0, host: LoopbackGuard.HOST }, ...rest];
  }

  static assert(server: net.Server): number {
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== LoopbackGuard.HOST)
      throw new MobileDevicesError('refused', 'The device relay is not bound to the loopback interface.');
    return address.port;
  }

  static rejectBrowsers(server: Server): void {
    server.prependListener('upgrade', (request: IncomingMessage, socket: Duplex) => {
      if (request.headers.origin !== undefined) socket.destroy();
    });
    server.prependListener('request', (request: IncomingMessage) => {
      if (request.headers.origin !== undefined) request.socket.destroy();
    });
  }

  static freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen({ port: 0, host: LoopbackGuard.HOST }, () => {
        const address = probe.address();
        const port = address && typeof address !== 'string' ? address.port : 0;
        probe.close(() => resolve(port));
      });
    });
  }
}
