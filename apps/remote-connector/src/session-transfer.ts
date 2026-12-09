import { RemoteTransferResultSchema, type RemoteHostResult, type RemoteTransferCommand } from '@pi-kit/remote-protocol';
import type { BackendClient } from './backend-client';
import { BackendFailureSchema } from './backend-schemas';
import { ConnectorLog } from './connector-log';

export class SessionTransfer {
  static readonly timeoutMs = 11_000;
  private readonly log = new ConnectorLog('session transfer');

  constructor(private readonly backend: BackendClient) {}

  async execute(command: RemoteTransferCommand): Promise<RemoteHostResult> {
    const unavailable = { status: 'rejected', message: 'Session transfer is unavailable on this host.' } as const;
    try {
      const reply = await this.backend.sessionTransfer(command, AbortSignal.timeout(SessionTransfer.timeoutMs));
      if (reply.ok) return RemoteTransferResultSchema.parse(reply.data);
      const failure = BackendFailureSchema.safeParse(reply.data);
      return reply.status === 409 && failure.success
        ? { status: 'rejected', message: failure.data.message }
        : unavailable;
    } catch (error) {
      this.log.problem(error);
      return unavailable;
    }
  }
}
