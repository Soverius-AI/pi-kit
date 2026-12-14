import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { EnvironmentsStore, readStorage, ToastStore, writeStorage } from '@pi-kit/data-access';
import { Language } from '@pi-kit/i18n';
import type { CloudDirectory, CloudTarget } from '@pi-kit/remote-protocol';

const preference = 'pi-kit.unified-view';
type Directory = { origin: string; id: string; directory: CloudDirectory | null };

@Injectable({ providedIn: 'root' })
export class MachineDirectory {
  private readonly toasts = inject(ToastStore);
  private readonly language = inject(Language);
  readonly active = signal<{ host: string; name: string; teamName: string } | null>(null);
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
    const unsubscribe = window.piKit.onCloudWorkbench?.((machine) => this.active.set(machine));
    const refresh = () => {
      if (!document.hidden) void this.refresh();
    };
    const timer = setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    inject(DestroyRef).onDestroy(() => {
      this.closed = true;
      unsubscribe?.();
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
  async back(): Promise<void> {
    await window.piKit?.openCloudTarget?.(null);
    this.active.set(null);
  }
  async open(machine?: CloudTarget, thread?: string): Promise<void> {
    try {
      if (machine) {
        const { team, host } = machine;
        const current = this.machines().find((m) => m.connected && m.team === team && m.host === host);
        if (!current || (thread && !current.threads.some((t) => t.id === thread)) || !window.piKit?.openCloudTarget)
          return;
        this.active.set(current);
        await window.piKit.openCloudTarget({ team, host, thread }, this.language.code());
      } else {
        const state = this.cloud();
        if (state) await window.piKit?.openCloudWorkspace?.(state.origin);
      }
    } catch {
      if (machine) {
        this.active.set(null);
        this.toasts.show('error', this.language.t('environments.projects.unavailable'), undefined, {
          label: this.language.t('environments.projects.retry'),
          run: () => void this.open(machine, thread),
        });
        void this.refresh();
      }
      this.unavailable.set(true);
    }
  }
}
