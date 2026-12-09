import type { RemoteUsageFrame } from '@pi-kit/remote-protocol';

export class UsageOutbox {
  static readonly capacity = 256;
  static readonly maxBufferedBytes = 128 * 1024;
  private readonly held: RemoteUsageFrame[] = [];
  private deliver?: (frame: RemoteUsageFrame) => boolean;

  readonly report = (frame: RemoteUsageFrame): void => {
    if (this.deliver?.(frame)) return;
    if (this.held.length >= UsageOutbox.capacity) this.held.shift();
    this.held.push(frame);
  };

  attach(deliver: (frame: RemoteUsageFrame) => boolean): void {
    this.deliver = deliver;
    while (this.held.length && deliver(this.held[0])) this.held.shift();
  }

  detach(): void {
    this.deliver = undefined;
  }
}
