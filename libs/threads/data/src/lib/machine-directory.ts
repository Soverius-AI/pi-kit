import { DestroyRef, Injectable, computed, inject, signal, effect, untracked } from '@angular/core';
import { cloudWorkbenchHost, type PiKitBridge } from '@pi-kit/api';
import { EnvironmentsStore, readStorage, ToastStore, writeStorage } from '@pi-kit/data-access';
import { Language } from '@pi-kit/i18n';
import { ThreadsStore } from './threads.store';
import type { ThreadAction, ThreadSummary } from '@pi-kit/protocol';
import type { CloudDirectory, CloudHostLink, CloudTarget } from '@pi-kit/remote-protocol';

const preference = 'pi-kit.unified-view';
type Directory = { origin: string; id: string; directory: CloudDirectory | null };

type DirectoryClient = Pick<PiKitBridge, 'cloudDirectory' | 'cloudThreads' | 'cloudThreadAction' | 'cloudCreateThread'>;

function accountDirectory(host: string): DirectoryClient {
  const api = import('../cloud-workbench');
  const account = async () => {
    const client = await api;
    const link = await client.browserDirectory(host);
    if (!link) throw new Error('Cloud directory unavailable.');
    return { client, directory: link.directory, source: { origin: location.origin, id: null } };
  };
  return {
    cloudDirectory: async () => (await api).browserDirectory(host),
    cloudThreads: async (_, target, archived) => (await api).cloudThreads(window, location.origin, target, archived),
    cloudThreadAction: async (_, target, action) => {
      const { client, directory, source } = await account();
      return client.cloudThreadAction(window, source, directory, target, action);
    },
    cloudCreateThread: async (_, target) => {
      const { client, directory, source } = await account();
      return client.cloudCreateThread(window, source, directory, target);
    },
  };
}

@Injectable({ providedIn: 'root' })
export class MachineDirectory {
  private readonly toasts = inject(ToastStore);
  private readonly language = inject(Language);
  readonly active = signal<{ peer?: true; host: string; name: string; teamName: string; thread?: string } | null>(null);
  private readonly environments = inject(EnvironmentsStore);
  private readonly cloud = signal<Directory | null>(null);
  private readonly browserHost =
    new URLSearchParams(location.search).get('pane') !== 'thread' &&
    document.querySelector('meta[name="pi-kit-cloud-directory"][content="account"]')
      ? cloudWorkbenchHost()
      : undefined;
  readonly browser = !!this.browserHost;
  private readonly client: DirectoryClient | undefined = this.browserHost
    ? accountDirectory(this.browserHost)
    : window.piKit;
  private readonly enabled = signal(readStorage(preference, 'controller'));
  readonly unavailable = signal(false);
  readonly link = computed((): CloudHostLink | undefined => {
    const state = this.cloud();
    return state ? { origin: state.origin, id: state.id } : undefined;
  });
  readonly linked = computed(() => !!this.cloud());
  readonly signIn = computed(() => this.cloud()?.directory === null);
  readonly available = computed(() => this.environments.hasPeers() || this.linked());
  readonly unified = computed(
    () =>
      !!this.active() ||
      (this.available() &&
        (this.enabled() === null ? this.browser && this.machines().length > 0 : this.enabled() === 'true')),
  );
  readonly machines = computed(() => {
    const state = this.cloud();
    return state?.directory?.filter((m) => m.host !== state.id) ?? [];
  });
  private previewOwner?: string;
  private readonly summaries = signal(new Map<string, Map<string, ThreadSummary>>());
  preview(host: string, id: string): ThreadSummary | undefined {
    return this.summaries().get(host)?.get(id);
  }
  private readonly previewSource = computed(() => (this.unified() ? this.cloud() : null));
  readonly entry = computed(() => {
    const state = this.cloud();
    return state?.directory?.find((m) => m.host === state.id);
  });
  readonly entryName = computed(() => this.entry()?.name);
  // The write and the connector inventory travel independently. Track one selection intent,
  // never repeat the write and never take focus back from a more recent user action.
  private pendingSelection?: { host: string; team: string; id: string; current: () => boolean };
  private selectionTimer?: ReturnType<typeof setTimeout>;
  private selectionRevision = 0;
  private pending = false;
  private closed = false;
  private readonly threads = inject(ThreadsStore);
  constructor() {
    effect(() => {
      const current = this.active();
      if (current?.peer && !this.hasPeer(current.host)) this.active.set(null);
    });
    if (!this.client?.cloudDirectory) return;
    effect((onCleanup) => {
      const state = this.previewSource();
      const fetch = this.client?.cloudThreads;
      if (!state?.directory || !fetch) {
        this.summaries.set(new Map());
        return;
      }
      const archived = this.threads.showArchived();
      const online = state.directory.filter((m) => m.connected && m.host !== state.id && m.threads.length);
      const owner = JSON.stringify([state.origin, state.id]);
      const old = this.previewOwner === owner ? untracked(this.summaries) : undefined;
      this.previewOwner = owner;
      const next = new Map<string, Map<string, ThreadSummary>>();
      let stale = false;
      onCleanup(() => {
        stale = true;
      });
      for (const m of online) {
        const cached = old?.get(m.host);
        if (cached) next.set(m.host, cached);
        // Keep slow hosts independent of discovery and every other machine.
        void fetch(state.origin, m.host, archived)
          .then((threads) => {
            if (stale) return;
            this.summaries.update((all) => new Map(all).set(m.host, new Map(threads.map((t) => [t.id, t]))));
          })
          .catch(() => {
            /* Keep this host’s previous preview until the next successful read. */
          });
      }
      this.summaries.set(next);
    });
    const unsubscribe = window.piKit?.onCloudWorkbench?.((machine) => {
      if (machine || !this.active()?.peer) this.active.set(machine);
    });
    const refresh = () => {
      if (!document.hidden) void this.refresh();
    };
    const timer = setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    inject(DestroyRef).onDestroy(() => {
      this.closed = true;
      this.cancelPendingSelection();
      unsubscribe?.();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    });
    refresh();
  }
  private cancelPendingSelection(): void {
    this.selectionRevision++;
    this.pendingSelection = undefined;
    clearTimeout(this.selectionTimer);
  }
  private followSelection(): void {
    const pending = this.pendingSelection;
    if (!pending) return;
    if (!pending.current()) return this.cancelPendingSelection();
    const machine = this.machines().find((m) => m.host === pending.host && m.team === pending.team);
    if (!machine?.threads.some((t) => t.id === pending.id)) return;
    this.cancelPendingSelection();
    void this.open(machine, pending.id);
  }
  private checkSelectionSoon(delay = 300): void {
    clearTimeout(this.selectionTimer);
    this.selectionTimer = setTimeout(async () => {
      if (!this.pendingSelection?.current()) return this.cancelPendingSelection();
      if (!document.hidden) await this.refresh();
      // Back off to the normal directory refresh rate for a slow or suspended host.
      if (this.pendingSelection && delay < 7500) this.checkSelectionSoon(delay * 2);
    }, delay);
  }
  async refresh(): Promise<void> {
    if (this.pending || !this.client?.cloudDirectory) return;
    this.pending = true;
    const before = this.cloud();
    try {
      const state = await this.client.cloudDirectory();
      if (!this.closed && before === this.cloud()) {
        this.cloud.set(state);
        const selected = this.active();
        if (this.browser && selected && !state?.directory?.some((m) => m.host === selected.host && m.connected))
          this.active.set(null);
        this.unavailable.set(false);
        this.followSelection();
      }
    } catch {
      // Drop unreadable account data on sign-out, permission changes and failed refreshes.
      const link = await window.piKit?.getCloudLink?.().catch(() => null);
      if (!this.closed) {
        this.cancelPendingSelection();
        if (this.browser) this.active.set(null);
        this.cloud.set(link ? { ...link, directory: [] } : null);
        this.unavailable.set(!!link);
      }
    } finally {
      this.pending = false;
    }
  }
  readonly creating = signal(false);
  async create(machine: CloudDirectory[number], project: string): Promise<void> {
    const link = this.link();
    const create = this.client?.cloudCreateThread;
    if (this.creating() || !link || !create) return;
    this.creating.set(true);
    try {
      await this.openCreated(link, machine, async (source) => {
        if (!source.projects?.includes(project)) throw new Error('Project unavailable.');
        return create(link, {
          host: source.host,
          team: source.team,
          project,
          title: this.language.t('threads.threadSidebar.newThread'),
        });
      });
    } catch {
      this.toasts.show('error', this.language.t('environments.projects.unavailable'));
    } finally {
      this.creating.set(false);
    }
  }

  private writable(link: CloudHostLink, { host, team }: CloudDirectory[number]) {
    const state = this.cloud();
    if (this.closed || !state || state.id !== link.id || state.origin !== link.origin) return;
    return state.directory?.find((m) => m.host === host && m.team === team && m.connected && m.threadAccess);
  }

  private async openCreated(
    link: CloudHostLink,
    machine: CloudDirectory[number],
    write: (source: CloudDirectory[number]) => Promise<string>,
  ): Promise<void> {
    const source = this.writable(link, machine);
    if (!source) throw new Error('Thread unavailable.');
    const { host, team } = source;
    const previous = this.active();
    const selected = this.threads.selectedId();
    this.cancelPendingSelection();
    const revision = this.selectionRevision;
    const stillHere = () =>
      revision === this.selectionRevision &&
      previous === this.active() &&
      selected === this.threads.selectedId() &&
      !!this.writable(link, machine);
    const id = await write(source);
    if (!this.writable(link, machine)) return;
    if (this.browser && host === link.id) {
      await this.threads.refresh();
      if (stillHere()) {
        if (previous) await this.back();
        this.threads.select(id);
      }
    } else if (stillHere()) {
      this.pendingSelection = { host, team, id, current: stillHere };
      this.checkSelectionSoon();
    }
    await this.refresh();
  }

  async edit(
    link: CloudHostLink,
    machine: CloudDirectory[number],
    thread: string,
    action: ThreadAction,
  ): Promise<void> {
    const change = this.client?.cloudThreadAction;
    const { host, team } = machine;
    const source = this.writable(link, machine);
    if (
      !source?.threads.some((t) => t.id === thread) ||
      !change ||
      (action === 'delete' && source.threadAccess !== 'manage')
    )
      throw new Error('Thread unavailable.');
    if (action === 'fork' || action === 'clone') {
      await this.openCreated(link, machine, async () => {
        const result = await change(link, { host, team, thread }, action);
        if (!result) throw new Error('Missing thread.');
        return result.id;
      });
      if (!(this.browser && host === link.id) && this.writable(link, machine))
        this.toasts.show(
          'success',
          this.language.t(
            action === 'fork' ? 'chat.commands.forkedIntoANewThread' : 'chat.commands.clonedIntoANewThread',
          ),
        );
      return;
    }
    const result = await change(link, { host, team, thread }, action);
    if (!this.writable(link, machine)) return;
    if (this.browser && host === link.id) {
      if ((!result || result.archived) && this.threads.selectedId() === thread) this.threads.select(undefined);
      await this.threads.refresh();
      void this.refresh();
      return;
    }
    // Reflect the confirmed result while the next inventory is in flight.
    this.summaries.update((all) => {
      const summaries = new Map(all.get(host));
      if (result) summaries.set(thread, result);
      else summaries.delete(thread);
      return new Map(all).set(host, summaries);
    });
    this.cloud.update((state) => {
      if (!state?.directory) return state;
      const directory = state.directory.map((m) => {
        if (m.host !== host || m.team !== team) return m;
        const threads = m.threads.flatMap((t) => {
          if (t.id !== thread) return [t];
          if (!result) return [];
          return [{ ...t, title: result.title ?? t.title, archived: result.archived ? (true as const) : undefined }];
        });
        return { ...m, threads };
      });
      return { ...state, directory };
    });
    const active = this.active();
    if ((!result || result.archived) && !active?.peer && active?.host === host && active.thread === thread)
      await this.back();
  }
  toggle(): void {
    this.cancelPendingSelection();
    const enabled = !this.unified();
    if (this.active()) void this.back();
    this.enabled.set(String(enabled));
    writeStorage(preference, String(enabled), 'controller');
    if (enabled) void this.refresh();
  }
  paneUnavailable(): void {
    this.active.set(null);
    this.toasts.show('error', this.language.t('environments.projects.unavailable'));
    void this.refresh();
  }
  private hasPeer(id: string): boolean {
    const manager = this.environments.manager();
    return (
      !!manager &&
      id !== this.environments.ownerId() &&
      (manager.self.instanceId === id || manager.peers.some((p) => p.peerId === id && p.state === 'active'))
    );
  }
  async openPeer(host: string, name: string, thread: string): Promise<void> {
    this.cancelPendingSelection();
    if (!this.hasPeer(host)) return;
    if (this.active() && !this.active()?.peer) await this.back();
    if (this.hasPeer(host)) this.active.set({ host, name, thread, peer: true, teamName: '' });
  }
  async back(): Promise<void> {
    this.cancelPendingSelection();
    const native = !this.active()?.peer;
    this.active.set(null);
    if (native) await window.piKit?.openCloudTarget?.(null);
  }
  async open(machine?: CloudTarget, thread?: string): Promise<void> {
    this.cancelPendingSelection();
    try {
      if (machine) {
        const { team, host } = machine;
        const current = this.machines().find((m) => m.connected && m.team === team && m.host === host);
        if (
          !current ||
          (thread && !current.threads.some((t) => t.id === thread)) ||
          (!this.browser && !window.piKit?.openCloudTarget)
        )
          return;
        this.active.set({ host, name: current.name, teamName: current.teamName, thread });
        if (!this.browser) await window.piKit?.openCloudTarget?.({ team, host, thread }, this.language.code());
      } else if (this.signIn() && window.piKit?.signInCloud) {
        if (await window.piKit.signInCloud()) await this.refresh();
      } else if (this.unavailable()) {
        await this.refresh();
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
      if (!machine) this.toasts.show('error', this.language.t('settings.remoteAccessSection.cloud.unavailable'));
      this.unavailable.set(true);
    }
  }
}
