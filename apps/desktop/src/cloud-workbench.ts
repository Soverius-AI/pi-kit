import type { BrowserViewport } from '@pi-kit/protocol';
import { visibleBounds } from './visible-bounds';
import { WebContentsView, type BrowserWindow, type Session } from 'electron';
import { CloudTargetSchema, type CloudDirectory, type CloudHostLink, type CloudTarget } from '@pi-kit/remote-protocol';

/** Only a computer or a specific session in Fleet can hand off to the desktop. */
export function fleetTarget(origin: string, address: string): CloudTarget | undefined {
  if (!URL.canParse(address)) return;
  const url = new URL(address);
  if (url.origin !== origin || url.username || url.password) return;
  const match = /^\/teams\/([^/]+)\/computers\/([^/]+)(?:\/sessions\/([^/]+))?$/.exec(url.pathname);
  if (!match) return;
  return CloudTargetSchema.safeParse({ team: match[1], host: match[2], thread: match[3] }).data;
}

type Machine = CloudDirectory[number];

/** The local renderer keeps its drafts and owns the return button. The remote
 * workbench is a separate sandbox with the team's login and no desktop preload. */
export class CloudWorkbench {
  private active?: {
    link: CloudHostLink;
    machine: Machine;
    owner: Electron.WebContents;
    layout: (bounds: BrowserViewport['bounds']) => void;
    select: (thread: string) => Promise<void>;
    ready: boolean;
    dispose: (replacing?: boolean) => void;
  };

  viewport(owner: Electron.WebContents, host: string, bounds: BrowserViewport['bounds']): void {
    if (this.active?.owner === owner && this.active.machine.host === host) this.active.layout(bounds);
  }
  private generation = 0;

  close(): void {
    this.generation++;
    const active = this.active;
    this.active = undefined;
    active?.dispose();
  }

  reconcile(link: CloudHostLink | null, directory: CloudDirectory | null): void {
    const current = this.active;
    if (!current) return;
    if (
      link?.origin !== current.link.origin ||
      link.id !== current.link.id ||
      !directory?.some((m) => m.host === current.machine.host && m.team === current.machine.team && m.connected)
    )
      this.close();
  }

  async open(
    win: BrowserWindow,
    target: CloudTarget,
    resolve: () => Promise<{ link: CloudHostLink; directory: CloudDirectory | null; session: Session }>,
    language?: string,
  ): Promise<boolean> {
    const generation = ++this.generation;
    const previous = this.active;
    if (previous && (previous.machine.host !== target.host || previous.machine.team !== target.team))
      previous.layout(null);
    const owner = win.webContents;
    const frame = owner.mainFrame;
    const selection = await resolve().catch((error: unknown) => {
      if (generation === this.generation) {
        this.close();
        throw error;
      }
      return null;
    });
    if (
      !selection ||
      generation !== this.generation ||
      win.isDestroyed() ||
      owner.isDestroyed() ||
      owner.mainFrame !== frame
    )
      return false;
    const { link, directory, session } = selection;
    const machine = directory?.find((m) => m.team === target.team && m.host === target.host);
    if (
      !machine?.connected ||
      machine.host === link.id ||
      (target.thread && !machine.threads.some((t) => t.id === target.thread))
    ) {
      this.close();
      throw new Error('Cloud computer or session unavailable.');
    }

    const announce = (thread?: string) =>
      owner.send('pi-kit:cloud-workbench', {
        host: machine.host,
        name: machine.name,
        teamName: machine.teamName,
        thread,
      });
    // A validated selection on the same host only changes the fragment. The remote
    // renderer keeps its connection, draft store and virtual transcript alive.
    if (
      previous?.ready &&
      previous.owner === owner &&
      previous.link.id === link.id &&
      previous.link.origin === link.origin &&
      previous.machine.host === machine.host &&
      previous.machine.team === machine.team &&
      target.thread
    ) {
      announce(target.thread);
      try {
        await previous.select(target.thread);
        return generation === this.generation;
      } catch (error) {
        if (generation !== this.generation) return false;
        this.close();
        throw error;
      }
    }
    this.active = undefined;
    previous?.dispose(true);

    const url = new URL('/workbench/' + machine.host, link.origin);
    url.searchParams.set('pane', 'thread');
    if (target.thread) url.searchParams.set('thread', target.thread);
    if (language && /^[a-zA-Z-]{2,16}$/.test(language)) url.searchParams.set('lang', language);
    const view = new WebContentsView({
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const contents = view.webContents;
    let attached = false;
    const close = () => {
      if (this.active === active) this.close();
    };
    let viewport: BrowserViewport['bounds'] = null;
    const layout = () => {
      const bounds = visibleBounds({ window: win, bounds: viewport });
      if (bounds) view.setBounds(bounds);
      view.setVisible(!!bounds);
    };
    const active = {
      link,
      machine,
      owner,
      ready: false,
      layout: (bounds: BrowserViewport['bounds']) => {
        viewport = bounds;
        if (attached) layout();
      },
      select: async (thread: string) => {
        const next = new URL(url);
        next.hash = new URLSearchParams({ thread }).toString();
        await contents.loadURL(next.href);
      },
      dispose: (replacing = false) => {
        win.off('resize', layout);
        win.off('closed', close);
        owner.off('did-start-loading', close);
        owner.off('render-process-gone', close);
        if (!win.isDestroyed()) {
          if (attached) win.contentView.removeChildView(view);
          if (!replacing && !owner.isDestroyed()) {
            owner.send('pi-kit:cloud-workbench', null);
            owner.focus();
          }
        }
        if (!contents.isDestroyed()) contents.close();
      },
    };
    this.active = active;
    win.on('resize', layout);
    win.once('closed', close);
    owner.once('did-start-loading', close);
    owner.once('render-process-gone', close);
    contents.once('destroyed', close);
    contents.once('render-process-gone', close);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // loadURL below is the only allowed top-level navigation, including during sign-in expiry.
    contents.on('will-frame-navigate', (event) => {
      if (event.isMainFrame) event.preventDefault();
    });
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame) event.preventDefault();
    });
    let accepted = false;
    contents.on('did-navigate', (_event, address, status) => {
      accepted = address === url.href && status === 200;
      if (!accepted && attached) close();
    });
    contents.on('did-navigate-in-page', (_event, address, main) => {
      if (!main || this.active !== active) return;
      const next = new URL(address);
      if (next.origin !== url.origin || next.pathname !== url.pathname || next.search !== url.search) return;
      const thread = new URLSearchParams(next.hash.slice(1)).get('paneThread');
      if (thread && /^[A-Za-z0-9_-]{1,128}$/.test(thread)) {
        active.ready = true;
        announce(thread);
      }
    });
    announce(target.thread);
    try {
      await contents.loadURL(url.href);
      if (generation !== this.generation) return false;
      if (!accepted) throw new Error('Cloud workbench unavailable.');
      // A self-hosted Cloud can still serve the pre-pane renderer. Suppress its
      // second navigation column without granting the page a desktop bridge.
      await contents.insertCSS(`
        .pk-shell:not([data-thread-pane]) { --pk-threads-col: 0px !important; }
        .pk-shell:not([data-thread-pane]) > pk-thread-sidebar,
        .pk-shell:not([data-thread-pane]) .pk-header > :is([for=t-threads],[data-testid=toggle-sidebar]) { display:none !important; }
      `);
      if (generation !== this.generation) return false;
      layout();
      win.contentView.addChildView(view);
      attached = true;
      if (viewport) contents.focus();
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      close();
      throw error;
    }
  }
}
