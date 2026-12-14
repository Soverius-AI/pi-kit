import { session, BrowserWindow, type WebContents, type Session } from 'electron';
import { createHash } from 'node:crypto';
import { CloudDirectorySchema, parseCloudOrigin, type CloudDirectory, type CloudTarget } from '@pi-kit/remote-protocol';
import { fleetTarget } from './cloud-workbench';

export class CloudWorkspaceWindow {
  private current?: { origin: string; window: BrowserWindow; ready: Promise<void> };

  private readonly configured = new WeakSet<Session>();

  constructor(private readonly icon: string) {}

  private static httpsUrl(value: string): URL | undefined {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url : undefined;
    } catch {
      return undefined;
    }
  }

  owns(contents: WebContents): boolean {
    const win = this.current?.window;
    return !!win && !win.isDestroyed() && win.webContents === contents;
  }

  private partition(origin: string): string {
    return `persist:pi-kit-cloud-${createHash('sha256').update(origin).digest('hex')}`;
  }

  account(origin: string): Session {
    if (parseCloudOrigin(origin) !== origin) throw new Error('Invalid Cloud URL.');
    const account = session.fromPartition(this.partition(origin));
    if (this.configured.has(account)) return account;
    this.configured.add(account);
    const allowClipboard = (permission: string, url: string) =>
      permission === 'clipboard-sanitized-write' && CloudWorkspaceWindow.httpsUrl(url)?.origin === origin;
    account.setPermissionRequestHandler((_, permission, callback, details) => {
      callback(allowClipboard(permission, details.requestingUrl));
    });
    account.setPermissionCheckHandler((_, permission, requestingOrigin) => {
      return allowClipboard(permission, requestingOrigin);
    });
    return account;
  }

  /** Reuse the Cloud window's signed-in account. The host enrollment key is never a user credential. */
  async directory(origin: string): Promise<CloudDirectory | null> {
    const response = await this.account(origin).fetch(origin + '/api/remote/cloud/directory', {
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error('Cloud directory unavailable.');
    return CloudDirectorySchema.parse(await response.json());
  }

  async open(value: unknown, select: (origin: string, target: CloudTarget) => Promise<boolean>): Promise<void> {
    const origin = parseCloudOrigin(value);
    if (!origin) throw new Error('Invalid Cloud URL.');

    if (this.current?.origin === origin && !this.current.window.isDestroyed()) {
      const { window, ready } = this.current;
      await ready;
      if (!window.isDestroyed()) {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      }
      return;
    }

    this.current?.window.destroy();
    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 375,
      minHeight: 480,
      show: false,
      icon: this.icon,
      title: `pi-kit Cloud — ${new URL(origin).host}`,
      webPreferences: {
        session: this.account(origin),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const contents = win.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', (event) => {
      if (event.isMainFrame && !CloudWorkspaceWindow.httpsUrl(event.url)) event.preventDefault();
    });
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame && !CloudWorkspaceWindow.httpsUrl(event.url)) event.preventDefault();
    });
    contents.on('did-navigate', (_event, url) => {
      const host = CloudWorkspaceWindow.httpsUrl(url)?.host;
      if (host) win.setTitle(`pi-kit Cloud — ${host}`);
    });
    // Fleet uses client-side routes. Leave sign-in, setup, and administration here.
    contents.on('did-navigate-in-page', (_event, address, mainFrame) => {
      if (!mainFrame || !win.isFocused()) return;
      const target = fleetTarget(origin, address);
      if (!target) return;
      void select(origin, target)
        .then((opened) => {
          if (opened && !win.isDestroyed()) win.destroy();
        })
        .catch(() => {
          // Keep Fleet available on older hosts or if the linked account changed.
        });
    });
    win.on('page-title-updated', (event) => event.preventDefault());
    win.once('closed', () => {
      if (this.current?.window === win) this.current = undefined;
    });

    const ready = win.loadURL(origin).then(() => {
      if (!win.isDestroyed()) win.show();
    });
    this.current = { origin, window: win, ready };
    try {
      await ready;
    } catch (error) {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
  }
}
