import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import { ConnectionScope } from '@pi-kit/remote-access/api';
import { WorkspaceConfigurationApi } from './workspace-configuration';

export class ReadinessPolicy {
  static readonly retryMs = 60_000;
}

export const ComputerReadinessStore = signalStore(
  { providedIn: 'root' },
  withState({ models: {} as Readonly<Record<string, boolean>> }),
  withMethods((store) => {
    const reading = new Map<string, Promise<void>>();
    const retryAt = new Map<string, number>();
    let scope = new AbortController();

    function record(host: string, hasModel: boolean): void {
      retryAt.delete(host);
      patchState(store, { models: { ...store.models(), [host]: hasModel } });
    }

    async function read(host: string, signal: AbortSignal): Promise<void> {
      try {
        const overview = await WorkspaceConfigurationApi.overview(
          WorkspaceConfigurationApi.channel(() => host),
          signal,
        );
        if (!signal.aborted) record(host, overview.defaultModel !== null);
      } catch {
        if (!signal.aborted) retryAt.set(host, Date.now() + ReadinessPolicy.retryMs);
      } finally {
        if (!signal.aborted) reading.delete(host);
      }
    }

    return {
      record,
      check(host: string, again = false): Promise<void> {
        const current = reading.get(host);
        if (current) return current;
        if (!again && (host in store.models() || (retryAt.get(host) ?? 0) > Date.now())) return Promise.resolve();
        const started = read(host, scope.signal);
        reading.set(host, started);
        return started;
      },
      clear(): void {
        scope.abort();
        scope = new AbortController();
        reading.clear();
        retryAt.clear();
        patchState(store, { models: {} });
      },
    };
  }),
  withHooks({ onInit: (store) => ConnectionScope.onLeave(() => store.clear()) }),
);
