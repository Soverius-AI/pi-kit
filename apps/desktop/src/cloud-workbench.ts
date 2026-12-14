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
  private active?: { link: CloudHostLink; machine: Machine; dispose: () => void };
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
      !directory?.some((m) => m.host === current.machine.host && m.team === current.machine.team)
    )
      this.close();
  }

  async open(
    win: BrowserWindow,
    target: CloudTarget,
    resolve: () => Promise<{ link: CloudHostLink; directory: CloudDirectory | null; session: Session }>,
    language?: string,
  ): Promise<boolean> {
    this.close();
    const generation = this.generation;
    const owner = win.webContents;
    const frame = owner.mainFrame;
    const selection = await resolve().catch((error: unknown) => {
      if (generation === this.generation) throw error;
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
    )
      throw new Error('Cloud computer or session unavailable.');

    const url = new URL('/workbench/' + machine.host, link.origin);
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
    const layout = () => {
      const [width, height] = win.getContentSize();
      // Keep the trusted return strip outside the bounds of remote content.
      const y = Math.ceil(40 * owner.getZoomFactor());
      view.setBounds({ x: 0, y, width, height: Math.max(0, height - y) });
    };
    const active = {
      link,
      machine,
      dispose: () => {
        win.off('resize', layout);
        win.off('closed', close);
        owner.off('did-start-loading', close);
        owner.off('render-process-gone', close);
        if (!win.isDestroyed()) {
          if (attached) win.contentView.removeChildView(view);
          if (!owner.isDestroyed()) {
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
    owner.send('pi-kit:cloud-workbench', { host: machine.host, name: machine.name, teamName: machine.teamName });
    try {
      await contents.loadURL(url.href);
      if (generation !== this.generation) return false;
      if (!accepted) throw new Error('Cloud workbench unavailable.');
      layout();
      win.contentView.addChildView(view);
      attached = true;
      contents.focus();
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      close();
      throw error;
    }
  }
}
