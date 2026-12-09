import type { RemoteUsageFrame } from '@pi-kit/remote-protocol';
import { ConnectorLog } from './connector-log';
import { UsageEventSchema, UsageMeter } from './usage-meter';

export class WorkbenchUsage {
  static readonly maxLineLength = 10 * 1024 * 1024;
  private readonly decoder = new TextDecoder();
  private readonly log = new ConnectorLog('workbench usage');
  private readonly meter: UsageMeter;
  private remainder = '';

  constructor(
    threadId: string,
    private readonly runId: string,
  ) {
    this.meter = new UsageMeter(threadId, runId, true);
  }

  append(chunk: Uint8Array): void {
    if (this.meter.settled) return;
    const lines = (this.remainder + this.decoder.decode(chunk, { stream: true })).split('\n');
    this.remainder = lines.pop() ?? '';
    if (this.remainder.length > WorkbenchUsage.maxLineLength) {
      this.meter.fail();
      return;
    }
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      try {
        const event = UsageEventSchema.safeParse(JSON.parse(line.slice(5)));
        if (!event.success) continue;
        if (event.data.type === 'RUN_STARTED') {
          this.meter.begin();
          if (event.data.runId !== this.runId) {
            this.meter.fail();
            return;
          }
        }
        if (this.meter.started) this.meter.observe(event.data);
      } catch (error) {
        this.log.problem(error);
        this.meter.fail();
      }
      if (this.meter.settled) return;
    }
  }

  report(): RemoteUsageFrame | undefined {
    return this.meter.report();
  }
}
