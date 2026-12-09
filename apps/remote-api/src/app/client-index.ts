import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ServerResponse } from 'node:http';
import { extname, resolve } from 'node:path';

export class ClientIndex {
  static readonly CONTENT_SECURITY_POLICY = [
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
  ].join('; ');

  private static readonly reserved = ['/api/', '/workbench/', '/workbench-assets/'];
  private static readonly probes = ['/healthz', '/readyz'];

  static serves(method: string, path: string): boolean {
    if (method !== 'GET' && method !== 'HEAD') return false;
    const address = path.toLowerCase().replace(/\/+$/, '');
    if (extname(address) || ClientIndex.probes.includes(address)) return false;
    return !ClientIndex.reserved.some((prefix) => (address + '/').startsWith(prefix));
  }

  static protect(this: void, response: ServerResponse, file: string): void {
    if (extname(file) === '.html') response.setHeader('Content-Security-Policy', ClientIndex.CONTENT_SECURITY_POLICY);
  }

  static fallback(webDirectory: string): RequestHandler {
    const index = resolve(webDirectory, 'index.html');
    const headers = { 'Cache-Control': 'no-cache', 'Content-Security-Policy': ClientIndex.CONTENT_SECURITY_POLICY };
    return (request: Request, response: Response, next: NextFunction): void => {
      if (!ClientIndex.serves(request.method, request.path)) {
        next();
        return;
      }
      response.sendFile(index, { headers }, (error) => {
        if (error && !response.headersSent) next();
      });
    };
  }
}
