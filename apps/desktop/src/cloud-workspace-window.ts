import { BrowserWindow, type WebContents } from 'electron';
import { createHash } from 'node:crypto';
import { parseCloudOrigin } from '@pi-kit/remote-protocol';

export class CloudWorkspaceWindow {
  private current?: { origin: string; window: BrowserWindow; ready: Promise<void> };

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

  async open(value: unknown): Promise<void> {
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
        partition: `persist:pi-kit-cloud-${createHash('sha256').update(origin).digest('hex')}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const contents = win.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const allowClipboard = (permission: string, url: string) =>
      permission === 'clipboard-sanitized-write' && CloudWorkspaceWindow.httpsUrl(url)?.origin === origin;
    contents.session.setPermissionRequestHandler((_, permission, callback, details) => {
      callback(allowClipboard(permission, details.requestingUrl));
    });
    contents.session.setPermissionCheckHandler((_, permission, requestingOrigin) => {
      return allowClipboard(permission, requestingOrigin);
    });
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
