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
