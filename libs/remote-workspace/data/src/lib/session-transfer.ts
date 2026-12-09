import {
  RemoteTransferPreviewSchema,
  RemoteTransferReceiptSchema,
  type RemoteTransferAddress,
  type RemoteTransferConfirmation,
  type RemoteTransferPreview,
  type RemoteTransferReceipt,
} from '@pi-kit/remote-protocol';
import { CloudHttp } from '@pi-kit/remote-cloud-http';

export class SessionTransferApi {
  private readonly http = new CloudHttp('/session-transfers');

  async inspect(address: RemoteTransferAddress, signal: AbortSignal): Promise<RemoteTransferPreview> {
    return RemoteTransferPreviewSchema.parse(await this.post('/preview', address, signal));
  }

  async confirm(
    address: RemoteTransferAddress,
    preview: RemoteTransferPreview,
    signal: AbortSignal,
  ): Promise<RemoteTransferReceipt> {
    return RemoteTransferReceiptSchema.parse(
      await this.post(
        '',
        { ...address, checkpoint: preview.source.checkpoint, checkout: preview.checkout.key },
        signal,
      ),
    );
  }

  private post(path: string, body: RemoteTransferAddress | RemoteTransferConfirmation, signal: AbortSignal) {
    return this.http.json(path, { method: 'POST', body, signal, timeout: 28_000 }, (response) =>
      CloudHttp.problem(response, 'cloud.workspace.transfer.failed'),
    );
  }
}
