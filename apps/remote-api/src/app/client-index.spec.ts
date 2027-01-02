import express from 'express';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClientIndex } from './client-index';

describe('ClientIndex', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pi-kit-client-index-'));
  const app = express();
  let origin = '';
  let close: () => void = () => undefined;

  beforeAll(async () => {
    writeFileSync(join(directory, 'index.html'), '<!doctype html><title>pi-kit Cloud</title>');
    writeFileSync(join(directory, 'main.js'), 'export {};');
    app.use(express.static(directory, { setHeaders: ClientIndex.protect }));
    app.use(ClientIndex.fallback(directory));
    app.use((_request, response) => void response.sendStatus(204));
    await new Promise<void>((resolve) => {
      const server = app.listen(0, '127.0.0.1', () => {
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        close = () => server.close();
        resolve();
      });
    });
  });

  afterAll(() => {
    close();
    rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    '/',
    '/index.html',
    '/fleet',
    '/Teams/11111111-1111-4111-8111-111111111111/',
    '/sessions?team=11111111-1111-4111-8111-111111111111',
    '/teams/11111111-1111-4111-8111-111111111111/computers/22222222-2222-4222-8222-222222222222/sessions/abc_DEF-1',
  ])('serves the client with its page security policy for %s', async (path) => {
    const response = await fetch(origin + path);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('pi-kit Cloud');
    const policy = response.headers.get('content-security-policy')?.split('; ');
    expect(policy).toEqual(
      expect.arrayContaining([
        "img-src 'self' data: blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
      ]),
    );
  });

  it('passes reserved routes and missing assets to the next handler', async () => {
    for (const path of [
      '/api',
      '/api/remote/cloud/unknown',
      '/Api/remote/cloud',
      '/API/remote/cloud/',
      '/api/',
      '/healthz',
      '/healthz/',
      '/HEALTHZ',
      '/readyz/',
      '/READYZ/',
      '/readyz//',
      '/workbench/host',
      '/WORKBENCH/host/',
      '/workbench-assets/missing',
      '/missing.js',
    ]) {
      const response = await fetch(origin + path);
      expect(response.status, path).toBe(204);
      expect(response.headers.has('content-security-policy'), path).toBe(false);
    }
  });

  it('sends scripts without the page policy', async () => {
    const script = await fetch(origin + '/main.js');
    expect(script.headers.has('content-security-policy')).toBe(false);
    expect(await script.text()).toBe('export {};');
  });

  it('answers only reads', async () => {
    expect((await fetch(origin + '/fleet', { method: 'POST' })).status).toBe(204);
    expect((await fetch(origin + '/fleet', { method: 'HEAD' })).status).toBe(200);
    expect(ClientIndex.serves('DELETE', '/fleet')).toBe(false);
  });
});
