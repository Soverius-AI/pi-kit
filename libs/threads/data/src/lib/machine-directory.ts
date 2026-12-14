import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { EnvironmentsStore, readStorage, writeStorage } from '@pi-kit/data-access';
import type { CloudDirectory, CloudTarget } from '@pi-kit/remote-protocol';

const preference = 'pi-kit.unified-view';
type Directory = { origin: string; id: string; directory: CloudDirectory | null };

@Injectable({ providedIn: 'root' })
export class MachineDirectory {
  private readonly environments = inject(EnvironmentsStore);
  private readonly cloud = signal<Directory | null>(null);
  private readonly enabled = signal(readStorage(preference, 'controller') === 'true');
  readonly unavailable = signal(false);
  readonly linked = computed(() => !!this.cloud());
  readonly signIn = computed(() => this.cloud()?.directory === null);
  readonly available = computed(() => this.environments.hasPeers() || this.linked());
  readonly unified = computed(() => this.available() && this.enabled());
  readonly machines = computed(() => {
    const state = this.cloud();
    return state?.directory?.filter((m) => m.host !== state.id) ?? [];
  });
  readonly entryName = computed(() => {
    const state = this.cloud();
    return state?.directory?.find((m) => m.host === state.id)?.name;
  });
  private pending = false;
  private closed = false;
  constructor() {
    if (!window.piKit?.cloudDirectory) return;
    const refresh = () => {
      if (!document.hidden) void this.refresh();
    };
    const timer = setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    inject(DestroyRef).onDestroy(() => {
      this.closed = true;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    });
    refresh();
  }
  async refresh(): Promise<void> {
    if (this.pending || !window.piKit?.cloudDirectory) return;
    this.pending = true;
    try {
      const state = await window.piKit.cloudDirectory();
      if (!this.closed) {
        this.cloud.set(state);
        this.unavailable.set(false);
      }
    } catch {
      // Drop unreadable account data on sign-out, permission changes and failed refreshes.
      const link = await window.piKit.getCloudLink?.().catch(() => null);
      if (!this.closed) {
        this.cloud.set(link ? { ...link, directory: [] } : null);
        this.unavailable.set(!!link);
      }
    } finally {
      this.pending = false;
    }
  }
  toggle(): void {
    this.enabled.update((v) => !v);
    writeStorage(preference, String(this.enabled()), 'controller');
    if (this.enabled()) void this.refresh();
  }
  async open(machine?: CloudTarget, thread?: string): Promise<void> {
    try {
      if (machine) {
        const { team, host } = machine;
        if (
          !this.machines().some(
            (m) => m.team === team && m.host === host && (!thread || m.threads.some((t) => t.id === thread)),
          )
        )
          return;
        await window.piKit?.openCloudTarget?.({ team, host, thread });
      } else {
        const state = this.cloud();
        if (state) await window.piKit?.openCloudWorkspace?.(state.origin);
      }
    } catch {
      this.unavailable.set(true);
    }
  }
}
