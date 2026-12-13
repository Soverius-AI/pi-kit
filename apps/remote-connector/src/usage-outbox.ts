import type { RemoteUsageFrame } from '@pi-kit/remote-protocol';

/**
 * Usage reports in the order they were metered. A busy transport holds the queue: nothing overtakes a held frame, and
 * the queue is retried while a connection stays attached. It lives in memory, so a connector restart loses it.
 */
export class UsageOutbox {
  static readonly capacity = 256;
  static readonly maxBufferedBytes = 128 * 1024;
  static readonly retryMs = 250;
  private readonly held: RemoteUsageFrame[] = [];
  private deliver?: (frame: RemoteUsageFrame) => boolean;
  private retry?: NodeJS.Timeout;
  /** Reports evicted unsent because the queue was full. */
  private evicted = 0;

  constructor(private readonly overflow: (dropped: RemoteUsageFrame, total: number) => void = () => undefined) {}

  get pending(): number {
    return this.held.length;
  }

  get dropped(): number {
    return this.evicted;
  }

  readonly report = (frame: RemoteUsageFrame): void => {
    this.held.push(frame);
    this.flush();
    while (this.held.length > UsageOutbox.capacity) {
      const dropped = this.held.shift() as RemoteUsageFrame;
      this.overflow(dropped, ++this.evicted);
    }
  };

  attach(deliver: (frame: RemoteUsageFrame) => boolean): void {
    this.deliver = deliver;
    this.flush();
  }

  detach(): void {
    this.deliver = undefined;
    clearTimeout(this.retry);
    this.retry = undefined;
  }

  private flush(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    const deliver = this.deliver;
    if (!deliver) return;
    try {
      while (this.held.length && deliver(this.held[0])) this.held.shift();
    } finally {
      if (this.held.length && this.deliver === deliver)
        this.retry = setTimeout(() => this.flush(), UsageOutbox.retryMs).unref();
    }
  }
}
