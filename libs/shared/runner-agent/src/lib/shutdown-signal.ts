export class ShutdownSignal {
  private readonly controller = new AbortController();

  constructor() {
    process.once('SIGINT', this.abort);
    process.once('SIGTERM', this.abort);
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  readonly abort = (): void => this.controller.abort();

  release(): void {
    process.off('SIGINT', this.abort);
    process.off('SIGTERM', this.abort);
  }
}
