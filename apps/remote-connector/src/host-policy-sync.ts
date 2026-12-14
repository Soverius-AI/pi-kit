import {
  RemoteVersionedHostPolicySchema,
  type CloudHostPolicyPush,
  type RemoteHostPolicyReceipt,
} from '@pi-kit/remote-protocol';
import { setTimeout as delay } from 'node:timers/promises';
import type { BackendClient } from './backend-client';
import { ConnectorLog } from './connector-log';

export class HostPolicySync {
  static readonly intervalMs = 5000;
  static readonly policyTimeoutMs = 4000;
  static readonly applyTimeoutMs = 4000;
  static readonly receiptTimeoutMs = 3000;
  static readonly receiptIntervalMs = 10_000;
  private readonly log = new ConnectorLog('host policy');
  private readonly endpoint: string;
  private lastReceiptAt = 0;

  constructor(
    origin: string,
    host: string,
    private readonly key: string,
    private readonly backend: BackendClient,
  ) {
    this.endpoint = `${origin}/api/remote/cloud/hosts/${host}`;
  }

  async watch(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.sync(signal);
        this.log.recovered();
      } catch (error) {
        if (!signal.aborted) this.log.recurring(error);
      }
      await delay(HostPolicySync.intervalMs, undefined, { signal }).catch(() => undefined);
    }
  }

  async sync(signal: AbortSignal): Promise<void> {
    const { changed, receipt } = await this.backend.applyHostPolicy(
      await this.policy(signal),
      AbortSignal.any([signal, AbortSignal.timeout(HostPolicySync.applyTimeoutMs)]),
    );
    if (changed) this.lastReceiptAt = 0;
    if (!receipt || Date.now() - this.lastReceiptAt < HostPolicySync.receiptIntervalMs) return;
    if (await this.confirm(receipt, signal)) this.lastReceiptAt = Date.now();
  }

  private async policy(signal: AbortSignal): Promise<CloudHostPolicyPush> {
    const response = await fetch(
      `${this.endpoint}/policy?version=2&skillInstalls=1&localSkills=1&directAccess=1&localModels=1&acp=1`,
      {
        headers: { Authorization: `Bearer ${this.key}` },
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(HostPolicySync.policyTimeoutMs)]),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Cloud did not return the team policy (${response.status}).`);
    }
    return RemoteVersionedHostPolicySchema.parse(await response.json());
  }

  private async confirm(receipt: RemoteHostPolicyReceipt, signal: AbortSignal): Promise<boolean> {
    const response = await fetch(`${this.endpoint}/policy-receipt`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(receipt),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(HostPolicySync.receiptTimeoutMs)]),
    });
    await response.body?.cancel();
    return response.ok;
  }
}
