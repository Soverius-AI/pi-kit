import { DestroyRef, inject, signal } from '@angular/core';
import { appSettingsSettings, cloudWorkbenchHost, isLocalExecution, unwrap, type ApiClient } from '@pi-kit/api';
import {
  CLOUD_HOST_POLICY_SETTING,
  CloudHostPolicyStatusSchema,
  type CloudHostPolicyStatus,
} from '@pi-kit/remote-protocol';

export class CloudHostPolicy {
  private static readonly pollMs = 5000;
  private readonly current = signal<CloudHostPolicyStatus | undefined>(undefined);
  readonly status = this.current.asReadonly();
  private scope = new AbortController();
  private closed = false;

  private constructor(
    private readonly client: ApiClient['client'],
    private readonly local: boolean,
  ) {}

  static watch(client: ApiClient['client'], local = isLocalExecution()): CloudHostPolicy {
    const policy = CloudHostPolicy.held(client, local);
    void policy.follow(policy.scope.signal, policy.linked());
    return policy;
  }

  static held(client: ApiClient['client'], local = isLocalExecution()): CloudHostPolicy {
    const policy = new CloudHostPolicy(client, local);
    inject(DestroyRef).onDestroy(() => {
      policy.closed = true;
      policy.scope.abort();
    });
    return policy;
  }

  link(linked: boolean): void {
    if (this.closed) return;
    this.scope.abort();
    this.scope = new AbortController();
    void this.follow(this.scope.signal, Promise.resolve(linked));
  }

  private async follow(signal: AbortSignal, known: Promise<boolean | undefined>): Promise<void> {
    const linked = await known;
    if (signal.aborted) return;
    if (linked === false) {
      this.current.set(undefined);
      return;
    }
    while (!signal.aborted) {
      try {
        const settings = await unwrap(appSettingsSettings({ client: this.client, signal }));
        if (signal.aborted) return;
        this.current.set(CloudHostPolicyStatusSchema.safeParse(settings[CLOUD_HOST_POLICY_SETTING]).data);
      } catch {
        if (signal.aborted) return;
      }
      if (!linked && !this.current()) return;
      await this.pause(signal);
    }
  }

  private async linked(): Promise<boolean | undefined> {
    if (cloudWorkbenchHost()) return true;
    const bridge = this.local ? window.piKit : undefined;
    if (!bridge?.getCloudLink) return undefined;
    try {
      return !!(await bridge.getCloudLink());
    } catch {
      return undefined;
    }
  }

  private pause(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, CloudHostPolicy.pollMs);
      signal.addEventListener('abort', finish, { once: true });
    });
  }
}
