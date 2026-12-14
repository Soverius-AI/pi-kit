import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { acpProvidersList, ApiClient, isLocalExecution, unwrap } from '@pi-kit/api';
import { acpProviderRegistry, type AcpProvider, type AcpProviderStatus } from '@pi-kit/protocol';
import { readStorage, withLatestRequest, withRequestStatus, writeStorage } from './store';

const MENU_KEY = 'pi-kit.acp-hidden.v1';

/** Only the local menu preference is editable. The host owns the executable and the CLI owns sign-in. */
export const AcpProvidersStore = signalStore(
  { providedIn: 'root' },
  withState(() => ({
    _statuses: [] as AcpProviderStatus[],
    _hidden: readStorage(MENU_KEY)?.split(',').filter(Boolean) ?? [],
  })),
  withProps(() => ({ local: typeof window !== 'undefined' && !!window.piKit && isLocalExecution() })),
  withRequestStatus(),
  withLatestRequest(),
  withComputed((store) => ({
    providers: computed(() =>
      acpProviderRegistry.list().map((provider) => ({
        ...provider,
        installed: store._statuses().some((item) => item.id === provider.id && item.installed),
        shown: !store._hidden().includes(provider.id),
      })),
    ),
  })),
  withComputed((store) => ({
    choices: computed(() => store.providers().filter((provider) => provider.installed && provider.shown)),
  })),
  withMethods((store) => {
    const client = inject(ApiClient).client;
    let detection: Promise<void> | undefined;
    return {
      async refresh(): Promise<void> {
        if (!store.local) return;
        if (store.loading()) return detection;
        store.requestStarted();
        detection = store
          ._request(
            'adapters',
            (signal) =>
              unwrap(acpProvidersList({ client, signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) })),
            {
              next: (statuses) => {
                patchState(store, { _statuses: statuses });
                store.requestDone();
              },
              error: (error) => {
                patchState(store, { _statuses: [] });
                store.requestFailed(error);
              },
            },
          )
          .then(() => undefined);
        return detection;
      },
      show(id: AcpProvider['id'], shown: boolean): void {
        const hidden = new Set(store._hidden());
        if (shown) hidden.delete(id);
        else hidden.add(id);
        patchState(store, { _hidden: [...hidden] });
        writeStorage(MENU_KEY, [...hidden].join(','));
      },
    };
  }),
  withHooks({
    onInit(store) {
      void store.refresh();
    },
  }),
);
export type AcpProvidersStore = InstanceType<typeof AcpProvidersStore>;
