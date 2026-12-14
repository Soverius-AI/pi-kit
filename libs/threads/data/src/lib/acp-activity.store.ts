import { computed, effect, inject, Injectable, signal } from '@angular/core';
import {
  acpProvidersActivity,
  acpProvidersTaskAction,
  ApiClient,
  canRunLocalEngines,
  errorMessage,
  unwrap,
} from '@pi-kit/api';
import { engineKey } from '@pi-kit/data-access';
import type { AcpActivity, AcpTaskAction } from '@pi-kit/protocol';
import { ThreadsStore } from './threads.store';

/** The composer, transcript and panel share one local subscription for the selected thread. */
@Injectable({ providedIn: 'root' })
export class AcpActivityStore {
  private readonly threads = inject(ThreadsStore);
  private readonly api = inject(ApiClient);
  private readonly key = computed(
    () => {
      const row = this.threads.selected();
      return row?.harness?.kind === 'acp' && !row.historyOnly && canRunLocalEngines()
        ? { id: row.id, engine: engineKey(row.harness) }
        : undefined;
    },
    { equal: (a, b) => a?.id === b?.id && a?.engine === b?.engine },
  );
  private readonly result = signal<{ key: { id: string; engine: string }; value: AcpActivity } | undefined>(undefined);
  private readonly activity = computed(() => (this.result()?.key === this.key() ? this.result()?.value : undefined));
  readonly version = computed(() => this.activity()?.protocolVersion);
  readonly commands = computed(() => this.activity()?.commands ?? []);
  readonly tasks = computed(() => this.activity()?.tasks ?? []);
  readonly launchesOnly = computed(() => this.tasks().every((task) => task.state === 'launched'));
  readonly subagentsOnly = computed(() => this.tasks().every((task) => task.kind === 'subagent'));
  readonly waiting = computed(
    () => this.tasks().filter((child) => child.permissions.length || child.state === 'waiting').length,
  );
  readonly running = computed(
    () => this.tasks().filter((child) => !child.permissions.length && child.state === 'running').length,
  );
  readonly finished = computed(() => this.tasks().filter((child) => child.state === 'finished').length);
  readonly acting = signal(false);
  readonly error = signal('');
  private refresh?: () => void;

  constructor() {
    effect((onCleanup) => {
      const key = this.key();
      this.result.set(undefined);
      this.error.set('');
      this.acting.set(false);
      if (!key) return;
      const abort = new AbortController();
      let loading = false,
        again = false;
      const read = async () => {
        if (loading) {
          again = true;
          return;
        }
        loading = true;
        try {
          const value = await unwrap(
            acpProvidersActivity({ client: this.api.client, path: { id: key.id }, signal: abort.signal }),
          );
          if (!abort.signal.aborted) this.result.set({ key, value });
        } catch (error) {
          if (!abort.signal.aborted) this.error.set(errorMessage(error));
        } finally {
          loading = false;
          if (again && !abort.signal.aborted) {
            again = false;
            void read();
          }
        }
      };
      const unsubscribe = this.threads.onStatusEvent((event) => {
        if (event.type === 'snapshot' || (event.type === 'acp-activity' && event.id === key.id)) void read();
      });
      this.refresh = () => void read();
      void read();
      onCleanup(() => {
        abort.abort();
        unsubscribe();
        this.refresh = undefined;
      });
    });
  }
  async act(child: string, body: AcpTaskAction) {
    const key = this.key();
    if (!key || this.acting()) return;
    this.acting.set(true);
    this.error.set('');
    try {
      await unwrap(acpProvidersTaskAction({ client: this.api.client, path: { id: key.id, task: child }, body }));
    } catch (error) {
      if (this.key() === key) this.error.set(errorMessage(error));
    } finally {
      if (this.key() === key) {
        this.acting.set(false);
        this.refresh?.();
      }
    }
  }
}
