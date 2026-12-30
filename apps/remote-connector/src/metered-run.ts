import { INTERACTIVE_USAGE_WINDOW_MS, type RemoteCommandResult, type RemoteUsageFrame } from '@pi-kit/remote-protocol';
import { BackendClient } from './backend-client';
import type { BackendEvent } from './backend-schemas';
import type { ReviseResult } from './command-replay';
import { ConnectorLog } from './connector-log';
import { HostRefusal } from './host-refusal';
import type { RunAcceptance } from './run-acceptance';
import { UsageMeter } from './usage-meter';

export class MeteredRun {
  private readonly log = new ConnectorLog('usage');

  constructor(
    private readonly backend: BackendClient,
    private readonly report: (frame: RemoteUsageFrame) => void,
  ) {}

  async start(
    threadId: string,
    operationId: string,
    body: unknown,
    acceptance: RunAcceptance,
    revise: ReviseResult,
  ): Promise<RemoteCommandResult> {
    const run = new AbortController();
    const cap = setTimeout(() => run.abort(), INTERACTIVE_USAGE_WINDOW_MS);
    cap.unref();
    const meter = new UsageMeter(threadId, operationId, false);
    return new Promise<RemoteCommandResult>((resolve, reject) => {
      let decided = false;
      let timedOut = false;
      let foreign = false;
      const startDeadline = setTimeout(() => {
        if (meter.started) {
          // The run may still go on, so only this response gives up. An edit stays unknown here, and its later decision
          // reaches the retry through `revise`.
          timedOut = true;
          resolve(acceptance.overdue());
        } else run.abort();
      }, BackendClient.commandTimeoutMs);
      const decide = (event: BackendEvent): void => {
        try {
          if (!acceptance.observe(event)) return;
          if (timedOut) revise(acceptance.result());
          else resolve(acceptance.result());
        } catch (error) {
          // Caught here, so a refusal does not cut off the usage of the run.
          if (timedOut && error instanceof HostRefusal) revise({ status: 'rejected', message: error.message });
          else reject(error);
        }
        decided = true;
        clearTimeout(startDeadline);
      };
      const follow = this.backend.run(body, run.signal, (event) => {
        if (meter.started) meter.observe(event);
        else if (event.type === 'RUN_STARTED') {
          meter.begin();
          foreign = event.runId !== operationId;
          if (foreign) meter.fail();
        }
        if (!decided) decide(event);
        return decided && (!meter.started || foreign || meter.finished);
      });

      void follow
        .then(
          () => resolve(acceptance.result()),
          (error: unknown) => {
            meter.fail();
            if (decided || timedOut) this.log.problem(error);
            else resolve(acceptance.interrupted(error));
          },
        )
        .catch(reject)
        .then(() => {
          clearTimeout(startDeadline);
          clearTimeout(cap);
          const frame = meter.report();
          if (frame) this.report(frame);
        })
        .catch((error: unknown) => this.log.problem(error));
    });
  }
}
