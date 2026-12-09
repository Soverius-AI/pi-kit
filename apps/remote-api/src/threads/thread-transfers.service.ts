import { Inject, Injectable } from '@nestjs/common';
import type {
  RemoteTransferAddress,
  RemoteTransferCommand,
  RemoteTransferConfirmation,
  RemoteTransferPreview,
  RemoteTransferReceipt,
} from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { HostConnectionsService } from '../hosts/host-connections.service';
import type { CloudCredentials } from '../identity/cloud-credentials';
import { RemotePrincipalService } from '../identity/remote-principal.service';
import { AuthorizedDispatch, TeamHostAccess, type DispatchNeed } from './authorized-dispatch.service';

@Injectable()
export class ThreadTransfersService {
  private static readonly NEED: DispatchNeed = {
    role: 'operator',
    refusal: { code: 'thread.transfer-role', message: 'Your current team role does not allow transfers.' },
  };

  constructor(
    @Inject(AuthorizedDispatch) private readonly dispatch: AuthorizedDispatch,
    @Inject(RemotePrincipalService) private readonly principal: RemotePrincipalService,
    @Inject(HostConnectionsService) private readonly connections: HostConnectionsService,
  ) {}

  async preview(transfer: RemoteTransferAddress, auth: CloudCredentials): Promise<RemoteTransferPreview> {
    const hosts = await this.authorize(transfer, auth);
    return this.dispatch.run(hosts, {
      send: async () => {
        const source = await this.request(transfer.source, { type: 'transferInspect', threadId: transfer.thread });
        if (source.status !== 'transferSource') throw this.unconfirmed();
        const checkout = await this.request(transfer.destination, {
          type: 'transferCheckout',
          repository: { repository: source.source.repository, commit: source.source.commit },
        });
        if (checkout.status !== 'transferCheckout') throw this.unconfirmed();
        return { source: source.source, checkout: checkout.checkout };
      },
    });
  }

  async confirm(transfer: RemoteTransferConfirmation, auth: CloudCredentials): Promise<RemoteTransferReceipt> {
    const hosts = await this.authorize(transfer, auth);
    const id = Digest.uuid([
      transfer.source,
      transfer.thread,
      transfer.destination,
      transfer.checkpoint,
      transfer.checkout,
    ]);
    return this.dispatch.run(hosts, {
      audit: {
        action: 'session.transfer.requested',
        target: `${transfer.source}/${transfer.thread}/${transfer.destination}/${id}`,
        result: () => ({ action: 'session.transfer.completed', target: `${transfer.destination}/${id}` }),
      },
      send: async () => {
        const source = await this.request(transfer.source, {
          type: 'transferRead',
          threadId: transfer.thread,
          checkpoint: transfer.checkpoint,
        });
        if (source.status !== 'transferHistory' || source.history.source.checkpoint !== transfer.checkpoint)
          throw this.unconfirmed();
        const destination = await this.request(transfer.destination, {
          type: 'transferImport',
          input: {
            id,
            checkout: transfer.checkout,
            sourceHost: transfer.source,
            sourceThread: transfer.thread,
            history: source.history,
          },
        });
        if (destination.status !== 'transferComplete' || destination.receipt.thread !== id) throw this.unconfirmed();
        return destination.receipt;
      },
    });
  }

  private async authorize(transfer: RemoteTransferAddress, auth: CloudCredentials): Promise<TeamHostAccess[]> {
    if (transfer.source === transfer.destination)
      throw CloudProblem.badRequest('thread.transfer-same-host', 'Choose a different destination.');
    const [source, destination] = await Promise.all([
      this.dispatch.resolve(transfer.source, auth, false),
      this.dispatch.resolve(transfer.destination, auth, false),
    ]);
    this.principal.checkWriteOrigin(source.session, auth.origin);
    if (
      !(source instanceof TeamHostAccess) ||
      !(destination instanceof TeamHostAccess) ||
      source.teamId !== destination.teamId
    )
      throw CloudProblem.notFound('thread.transfer-other-team', 'Choose a remote in the same team.');
    return [
      this.dispatch.authorize(source, ThreadTransfersService.NEED),
      this.dispatch.authorize(destination, ThreadTransfersService.NEED),
    ];
  }

  private async request(host: string, command: RemoteTransferCommand) {
    const overview = this.connections.snapshot(host);
    if (overview.state !== 'online')
      throw CloudProblem.conflict('thread.transfer-offline', 'Both remotes must be online.');
    if (!overview.canTransferSessions)
      throw CloudProblem.conflict(
        'thread.transfer-unsupported',
        'Both remotes need an updated connector with remote control enabled.',
      );
    const result = await this.connections.dispatch(host, command);
    if (result.status === 'rejected') throw CloudProblem.conflict('thread.host-rejected', result.message);
    return result;
  }

  private unconfirmed() {
    return CloudProblem.conflict('thread.transfer-unconfirmed', 'The remote did not confirm the transfer.');
  }
}
