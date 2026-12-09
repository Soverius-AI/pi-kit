import type { RemoteHostPolicyState } from '@pi-kit/remote-protocol';

export type HostPolicyRecord = { revision: number; appliedRevision: number | null; confirmedAt: Date | null };

export class HostPolicy {
  static readonly RECEIPT_MAX_AGE_MS = 30_000;

  static state({ revision, appliedRevision, confirmedAt }: HostPolicyRecord, now: number): RemoteHostPolicyState {
    const state =
      !confirmedAt || appliedRevision === null
        ? 'unconfirmed'
        : appliedRevision === revision && now - confirmedAt.getTime() <= HostPolicy.RECEIPT_MAX_AGE_MS
          ? 'applied'
          : 'stale';
    return { state, revision, appliedRevision, confirmedAt: confirmedAt?.toISOString() ?? null };
  }
}
