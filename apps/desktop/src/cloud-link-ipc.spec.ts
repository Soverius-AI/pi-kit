import { describe, expect, it, vi } from 'vitest';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { CloudLinkIpc } from './cloud-link-ipc';

const origin = 'https://cloud.pi-kit.dev';
const code = 'a'.repeat(43);
const id = '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';

function setup(allowed = true) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, value?: unknown) => Promise<unknown>>();
  const ipc = { handle: vi.fn((channel, listener) => handlers.set(channel, listener)) } as Pick<IpcMain, 'handle'>;
  const controller = {
    status: vi.fn(async (): Promise<{ origin: string; id: string } | null> => null),
    connect: vi.fn(async (_setup: { origin: string; code: string }) => undefined),
    disconnect: vi.fn(async () => undefined),
  };
  const fromRenderer = vi.fn(() => allowed);
  const shuttingDown = vi.fn(() => false);
  new CloudLinkIpc(controller, fromRenderer, shuttingDown).register(ipc);
  const event = {} as IpcMainInvokeEvent;
  const call = (action: 'status' | 'connect' | 'disconnect', value?: unknown) =>
    handlers.get(`pi-kit:cloud-link-${action}`)!(event, value);
  return { controller, handlers, shuttingDown, call };
}

describe('Cloud link IPC', () => {
  it('registers status, connect and disconnect without calling the host', () => {
    const { controller, handlers } = setup();
    expect([...handlers.keys()]).toEqual([
      'pi-kit:cloud-link-status',
      'pi-kit:cloud-link-connect',
      'pi-kit:cloud-link-disconnect',
    ]);
    for (const method of Object.values(controller)) expect(method).not.toHaveBeenCalled();
  });

  it.each(['status', 'connect', 'disconnect'] as const)('denies untrusted %s before the host', async (action) => {
    const { controller, call } = setup(false);
    await expect(call(action, { origin, code })).rejects.toThrow('forbidden');
    for (const method of Object.values(controller)) expect(method).not.toHaveBeenCalled();
  });

  it('returns only a validated link or null', async () => {
    const { controller, call } = setup();
    await expect(call('status')).resolves.toBeNull();
    controller.status.mockResolvedValue({ origin, id, key: 'secret' } as never);
    await expect(call('status')).resolves.toEqual({ origin, id });
    for (const link of [undefined, { origin: 'http://cloud.pi-kit.dev', id }, { origin, id: 'x' }]) {
      controller.status.mockResolvedValue(link as never);
      await expect(call('status')).rejects.toThrow('Invalid');
    }
  });

  it('forwards only a strict HTTPS origin and setup code, and resolves nothing', async () => {
    const { controller, call } = setup();
    for (const value of [
      undefined,
      null,
      [],
      origin,
      { origin: 'http://cloud.pi-kit.dev', code },
      { origin: origin + '/', code },
      { origin, code: 'short' },
      { origin, code, extra: true },
    ])
      await expect(call('connect', value)).rejects.toThrow('setup code');
    expect(controller.connect).not.toHaveBeenCalled();
    await expect(call('connect', { origin, code })).resolves.toBeUndefined();
    expect(controller.connect).toHaveBeenCalledExactlyOnceWith({ origin, code });
  });

  it('refuses changes while quitting but still reports status', async () => {
    const { controller, shuttingDown, call } = setup();
    shuttingDown.mockReturnValue(true);
    await expect(call('connect', { origin, code })).rejects.toThrow('forbidden');
    await expect(call('disconnect')).rejects.toThrow('forbidden');
    await expect(call('status')).resolves.toBeNull();
    expect(controller.connect).not.toHaveBeenCalled();
    expect(controller.disconnect).not.toHaveBeenCalled();
  });

  it('disconnects on a trusted request and resolves nothing', async () => {
    const { controller, call } = setup();
    await expect(call('disconnect')).resolves.toBeUndefined();
    expect(controller.disconnect).toHaveBeenCalledOnce();
  });
});
