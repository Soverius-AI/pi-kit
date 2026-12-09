import { INTERACTIVE_USAGE_WINDOW_MS, type RemoteCommandResult, type RemoteUsageFrame } from '@pi-kit/remote-protocol';
import { BackendClient } from './backend-client';
import { ConnectorLog } from './connector-log';
import { HostRefusal } from './host-refusal';
import { UsageMeter } from './usage-meter';

export class MeteredRun {
  private readonly log = new ConnectorLog('usage');

  constructor(
    private readonly backend: BackendClient,
    private readonly report: (frame: RemoteUsageFrame) => void,
  ) {}

  async start(threadId: string, operationId: string, body: unknown): Promise<RemoteCommandResult> {
    const run = new AbortController();
    const startDeadline = setTimeout(() => run.abort(), BackendClient.commandTimeoutMs);
    const cap = setTimeout(() => run.abort(), INTERACTIVE_USAGE_WINDOW_MS);
    cap.unref();
    const meter = new UsageMeter(threadId, operationId, false);
    const accepted = await new Promise<boolean>((resolve, reject) => {
      const follow = this.backend.run(body, run.signal, (event) => {
        if (meter.started) {
          meter.observe(event);
          return meter.finished;
        }
        if (event.type === 'RUN_ERROR') throw new HostRefusal('The host could not start this operation.');
        if (event.type !== 'RUN_STARTED') return false;
        clearTimeout(startDeadline);
        meter.begin();
        if (event.runId !== operationId) meter.fail();
        resolve(true);
        return event.runId !== operationId;
      });
      follow.then(() => resolve(false), reject);
      void follow
        .catch((error: unknown) => {
          if (meter.started) this.log.problem(error);
          meter.fail();
        })
        .then(() => {
          clearTimeout(startDeadline);
          clearTimeout(cap);
          const frame = meter.report();
          if (frame) this.report(frame);
        })
        .catch((error: unknown) => this.log.problem(error));
    });
    return accepted
      ? { status: 'accepted' }
      : { status: 'rejected', message: 'The host did not start this operation.' };
  }
}
