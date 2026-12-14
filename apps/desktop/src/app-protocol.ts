import { protocol, net } from 'electron';
import { existsSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const APP_SCHEME = 'app';
export const APP_ORIGIN = `${APP_SCHEME}://pi-kit`;

/** Must run before `app.whenReady()`. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/**
 * Serves the static Angular build from `root` on app://pi-kit/ with an SPA fallback and a strict
 * CSP that only lets the page talk to its own origin, the backend and OpenFreeMap's map tiles, and load https images and media.
 */
export function serveRenderer(root: string, backendUrl: string): void {
  const policy = (pane: boolean) =>
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self'",
      "img-src 'self' data: blob: https:",
      "media-src 'self' https:",
      "worker-src 'self' blob:",
      `connect-src 'self' ${backendUrl} https://tiles.openfreemap.org`,
      // The peer renderer can host the sandbox proxy but cannot nest another workbench.
      `frame-src ${backendUrl}${pane ? '' : ' ' + APP_ORIGIN + '/peer-pane'}`,
      "object-src 'none'",
      "base-uri 'self'",
      pane ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
    ].join('; ');

  const csp = policy(false);
  const paneCsp = policy(true);
  protocol.handle(APP_SCHEME, async (request) => {
    const { pathname } = new URL(request.url);
    // A one-time legacy preference migration runs in a separate hidden renderer, before the chat window exists.
    if (pathname === '/__ui-storage')
      return new Response('<!doctype html><meta charset="utf-8"><title>UI storage migration</title>', {
        headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': csp },
      });
    let file = normalize(join(root, decodeURIComponent(pathname)));
    if (file !== root && !file.startsWith(root + sep)) {
      return new Response('Forbidden', { status: 403 });
    }
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html');
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set('Content-Security-Policy', pathname === '/peer-pane' ? paneCsp : csp);
    return new Response(res.body, { status: res.status, headers });
  });
}
