import { EventEmitter } from 'node:events';
import type { BrowserWindow, Session } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { CloudWorkbench, fleetTarget } from './cloud-workbench';

const origin = 'https://cloud.example.org';
const link = { origin, id: '18a58119-b6fc-4270-adee-8910edcc384c' };
const team = 'b8fb4c53-74d6-4fdc-8eec-a430ce37feda';
const host = '0ee182d2-8b62-4f61-a44b-fbbe0155cb46';
const machine = {
  team,
  host,
  name: 'Build',
  teamName: 'Engineering',
  connected: true,
  threads: [{ id: 't1', title: 'Review', activity: 'idle' as const }],
};
const account = { session: {} as Session, link, directory: [machine] };
const target = { team, host, thread: 't1' };
const base = origin + '/teams/' + team + '/computers/' + host;

const view = vi.hoisted(() => ({ status: 200, attach: vi.fn(), detach: vi.fn(), close: vi.fn(), load: vi.fn() }));
vi.mock('electron', () => ({
  WebContentsView: class {
    setBounds = vi.fn();
    setVisible = vi.fn();
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      close: view.close,
      insertCSS: vi.fn(),
      focus: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      loadURL: async (url: string) => {
        view.load(url);
        if (!new URL(url).hash) this.webContents.emit('did-navigate', {}, url, view.status);
      },
    });
  },
}));

function desktop() {
  vi.clearAllMocks();
  view.status = 200;
  const owner = Object.assign(new EventEmitter(), {
    mainFrame: {},
    send: vi.fn(),
    isDestroyed: () => false,
    getZoomFactor: () => 1,
    focus: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: owner,
    isDestroyed: () => false,
    getContentSize: () => [1000, 700],
    contentView: { addChildView: view.attach, removeChildView: view.detach },
  }) as unknown as BrowserWindow;
  return { window, owner, workbench: new CloudWorkbench() };
}

describe('Cloud workbench handoff', () => {
  it('only accepts computer and session routes from the exact account origin', () => {
    expect(fleetTarget(origin, base)).toEqual({ team, host });
    expect(fleetTarget(origin, base + '/sessions/t1')).toEqual(target);
    for (const address of [
      base.replace(origin, origin + '.example.com'),
      base + '/setup/models',
      base + '/sessions/a%2Fb',
      base.replace(team, 'bad-id'),
      origin + '/fleet',
    ])
      expect(fleetTarget(origin, address)).toBeUndefined();
  });

  it('mounts the requested thread in the existing window and tears down on lost access', async () => {
    const { window, owner, workbench } = desktop();
    await workbench.open(window, target, async () => account, 'de');
    expect(view.load).toHaveBeenCalledWith(origin + '/workbench/' + host + '?pane=thread&thread=t1&lang=de');
    const child = view.attach.mock.calls[0][0];
    expect(child.setVisible).toHaveBeenLastCalledWith(false);
    workbench.viewport(window.webContents, host, { x: 320, y: 40, width: 900, height: 700 });
    expect(child.setBounds).toHaveBeenLastCalledWith({ x: 320, y: 40, width: 680, height: 660 });
    workbench.viewport(window.webContents, host, null);
    expect(child.setVisible).toHaveBeenLastCalledWith(false);
    const preventDefault = vi.fn();
    child.webContents.emit('will-redirect', { isMainFrame: true, preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    workbench.reconcile(link, [machine]);
    expect(view.detach).not.toHaveBeenCalled();
    workbench.reconcile(link, []);
    expect(view.detach).toHaveBeenCalledWith(child);
    expect(view.close).toHaveBeenCalledOnce();
    expect(owner.send).toHaveBeenLastCalledWith('pi-kit:cloud-workbench', null);
    expect(window.listenerCount('resize')).toBe(0);
  });

  it('reuses a ready conversation pane for a verified selection on the same host', async () => {
    const { window, workbench } = desktop();
    await workbench.open(window, target, async () => account);
    const child = view.attach.mock.calls[0][0];
    const url = view.load.mock.calls[0][0];
    child.webContents.emit('did-navigate-in-page', {}, url + '#paneThread=t1', true);
    const next = { ...target, thread: 't2' };
    await workbench.open(window, next, async () => ({
      ...account,
      directory: [{ ...machine, threads: [{ ...machine.threads[0], id: 't2' }] }],
    }));
    expect(view.load).toHaveBeenLastCalledWith(url + '#thread=t2');
    expect(view.attach).toHaveBeenCalledOnce();
    expect(view.detach).not.toHaveBeenCalled();
    await expect(workbench.open(window, next, async () => account)).rejects.toThrow();
    expect(view.close).toHaveBeenCalledOnce();
  });

  it('does not open a stale, offline or local target', async () => {
    const { window, workbench } = desktop();
    for (const directory of [[], [{ ...machine, connected: false }], [{ ...machine, threads: [] }]])
      await expect(workbench.open(window, target, async () => ({ ...account, directory }))).rejects.toThrow();
    await expect(
      workbench.open(window, target, async () => ({ ...account, link: { origin, id: host } })),
    ).rejects.toThrow();
    expect(view.load).not.toHaveBeenCalled();
  });

  it('honors Back during lookup and never covers the local window with an error response', async () => {
    const { window, workbench } = desktop();
    const pending = workbench.open(window, target, async () => account);
    workbench.close();
    expect(await pending).toBe(false);
    expect(view.load).not.toHaveBeenCalled();
    view.status = 403;
    await expect(workbench.open(window, target, async () => account)).rejects.toThrow();
    expect(view.attach).not.toHaveBeenCalled();
    expect(view.close).toHaveBeenCalledOnce();
  });
});
