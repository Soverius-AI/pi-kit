import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  CloudHostLinkSchema,
  CloudHostLinkSetupSchema,
  type CloudHostLink,
  type CloudHostLinkSetup,
} from '@pi-kit/remote-protocol';

export interface CloudLinkController {
  status(): Promise<CloudHostLink | null>;
  connect(setup: CloudHostLinkSetup): Promise<void>;
  disconnect(): Promise<void>;
}

export class CloudLinkIpc {
  constructor(
    private readonly controller: CloudLinkController,
    private readonly fromRenderer: (event: IpcMainInvokeEvent) => boolean,
    private readonly shuttingDown: () => boolean,
  ) {}

  register(ipc: Pick<IpcMain, 'handle'>): void {
    ipc.handle('pi-kit:cloud-link-status', async (event) => {
      if (!this.fromRenderer(event)) throw new Error('forbidden');
      const link = CloudHostLinkSchema.nullable().safeParse(await this.controller.status());
      if (!link.success) throw new Error('Invalid Cloud status.');
      return link.data;
    });
    ipc.handle('pi-kit:cloud-link-connect', async (event, value: unknown) => {
      if (!this.fromRenderer(event) || this.shuttingDown()) throw new Error('forbidden');
      const setup = CloudHostLinkSetupSchema.safeParse(value);
      if (!setup.success) throw new Error('Enter your Cloud HTTPS address and the setup code from Cloud.');
      await this.controller.connect(setup.data);
    });
    ipc.handle('pi-kit:cloud-link-disconnect', async (event) => {
      if (!this.fromRenderer(event) || this.shuttingDown()) throw new Error('forbidden');
      await this.controller.disconnect();
    });
  }
}
