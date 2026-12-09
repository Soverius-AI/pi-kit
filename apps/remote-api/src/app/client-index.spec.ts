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
    app.get('/workbench/:host', (_request, response) => void response.send('workbench'));
    app.get('/healthz', (_request, response) => void response.json({ status: 'ok' }));
    app.get('/readyz', (_request, response) => void response.status(503).json({ status: 'down' }));
    app.get('/api/remote/cloud', (_request, response) => void response.json({ teams: [] }));
    app.use((_request, response) => void response.status(404).json({ message: 'Not found' }));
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
    '/fleet',
    '/sessions?team=11111111-1111-4111-8111-111111111111',
    '/teams/11111111-1111-4111-8111-111111111111/computers/22222222-2222-4222-8222-222222222222/sessions/abc_DEF-1',
    '/teams/11111111-1111-4111-8111-111111111111/settings/members',
    '/setup/desktop',
    '/sign-in',
  ])('serves the client for %s', async (path) => {
    const response = await fetch(origin + path);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('pi-kit Cloud');
  });

  it('leaves the API, the workbench, probes and files to their own handlers', async () => {
    expect((await fetch(origin + '/api/remote/cloud/unknown')).status).toBe(404);
    expect((await fetch(origin + '/api')).status).toBe(404);
    expect(await (await fetch(origin + '/workbench/22222222-2222-4222-8222-222222222222')).text()).toBe('workbench');
    expect(await (await fetch(origin + '/healthz')).json()).toEqual({ status: 'ok' });
    expect((await fetch(origin + '/missing.js')).status).toBe(404);
    expect((await fetch(origin + '/workbench-assets/missing')).status).toBe(404);
    expect(await (await fetch(origin + '/main.js')).text()).toBe('export {};');
  });

  it.each(['/healthz/', '/HEALTHZ', '/readyz/', '/READYZ/'])('leaves the probe %s to its handler', async (path) => {
    const response = await fetch(origin + path);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.status).toBe(path.toLowerCase().startsWith('/readyz') ? 503 : 200);
  });

  it.each([
    '/Api/remote/cloud',
    '/API/remote/cloud/',
    '/api/',
    '/Api',
    '/readyz//',
    '/WORKBENCH/22222222-2222-4222-8222-222222222222/',
  ])('never answers %s with the client', async (path) => {
    expect(await (await fetch(origin + path)).text()).not.toContain('pi-kit Cloud');
    expect(ClientIndex.serves('GET', path)).toBe(false);
  });

  it.each(['/', '/index.html', '/fleet', '/Teams/11111111-1111-4111-8111-111111111111/'])(
    'sends the client page %s with a policy that keeps remote images, plugins and foreign frames out',
    async (path) => {
      const response = await fetch(origin + path);
      expect(await response.text()).toContain('pi-kit Cloud');
      const policy = (response.headers.get('content-security-policy') ?? '').split('; ');
      expect(policy).toEqual(
        expect.arrayContaining([
          "img-src 'self' data: blob:",
          "object-src 'none'",
          "base-uri 'self'",
          "frame-ancestors 'self'",
        ]),
      );
    },
  );

  it('sends scripts and missing files without the page policy', async () => {
    expect((await fetch(origin + '/main.js')).headers.get('content-security-policy')).toBeNull();
    expect((await fetch(origin + '/api/remote/cloud')).headers.get('content-security-policy')).toBeNull();
  });

  it('answers only reads', async () => {
    expect((await fetch(origin + '/fleet', { method: 'POST' })).status).toBe(404);
    expect((await fetch(origin + '/fleet', { method: 'HEAD' })).status).toBe(200);
    expect(ClientIndex.serves('DELETE', '/fleet')).toBe(false);
  });
});
