import type { HostRefusalCode } from '@pi-kit/remote-protocol';

export class HostRefusal extends Error {
  constructor(
    message: string,
    readonly transient = false,
    readonly code?: HostRefusalCode,
  ) {
    super(message);
  }
}

/** The connector gave up reading the stream. Once a run has started, this says nothing about what the host did. */
export class OversizedEvent extends HostRefusal {
  constructor() {
    super('The host event is too large.');
  }
}
