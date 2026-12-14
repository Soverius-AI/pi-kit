import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { acpProvidersList, ApiClient, isLocalExecution, unwrap } from '@pi-kit/api';
import {
  defaultThreadEngine as pi,
  acpProviderRegistry,
  type CustomAcpAgent,
  type CustomAcpConfig,
  type AcpProviderStatus,
} from '@pi-kit/protocol';
import { readStorage, withLatestRequest, withRequestStatus, writeStorage } from './store';

export const DEFAULT_ENGINE = 'pi-kit.default-engine.v1';
export function savedEngine(): string {
  const key = readStorage(DEFAULT_ENGINE);
  return key === 'freehand' || key === 'freehand-extended' ? 'acp:freehand' : (key ?? pi.key);
}

const ADDED_KEY = 'pi-kit.acp-added.v1';

function addedAgents(): string[] {
  const saved = readStorage(ADDED_KEY);
  if (saved !== null) return saved.split(',').filter(Boolean);

  // Before opt-in, a saved default was the only positive selection we recorded.
  const key = savedEngine();
  const id = key.slice('acp:'.length);
  return key.startsWith('acp:') &&
    acpProviderRegistry.get(id) &&
    !readStorage('pi-kit.acp-hidden.v1')?.split(',').includes(id)
    ? [id]
    : [];
}

/** Only the local desktop bridge can manage custom adapter commands. */
export const AcpProvidersStore = signalStore(
  { providedIn: 'root' },
  withState(() => ({
    _custom: [] as CustomAcpAgent[],
    _statuses: [] as AcpProviderStatus[],
    _added: addedAgents(),
  })),
  withProps(() => ({ local: typeof window !== 'undefined' && !!window.piKit && isLocalExecution() })),
  withRequestStatus(),
  withLatestRequest(),
  withComputed((store) => ({
    providers: computed(() =>
      [...acpProviderRegistry.list(), ...store._custom()].map((provider) => ({
        ...provider,
        installed: store._statuses().some((item) => item.id === provider.id && item.installed),
        shown: !('setup' in provider) || store._added().includes(provider.id),
      })),
    ),
  })),
  withComputed((store) => ({
    choices: computed(() => store.providers().filter((provider) => provider.installed && provider.shown)),
  })),
  withMethods((store) => {
    const client = inject(ApiClient).client;
    let detection: Promise<void> | undefined;
    function saveAdded(ids: string[]) {
      patchState(store, { _added: ids });
      writeStorage(ADDED_KEY, ids.join(','));
    }
    return {
      async refresh(force = false): Promise<void> {
        if (!store.local) return;
        if (!force && store.loading()) return detection;
        store.requestStarted();
        detection = store
          ._request(
            'adapters',
            (signal) =>
              Promise.all([
                unwrap(acpProvidersList({ client, signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) })),
                window.piKit?.customAcpAgents?.() ?? [],
              ]),
            {
              next: ([statuses, custom]) => {
                patchState(store, { _statuses: statuses, _custom: custom });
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
      // A native confirmation can refocus the window and start detection before the file changes.
      // Supersede that read after a successful add or removal.
      async add(config: CustomAcpConfig) {
        if (!store.local || !(await window.piKit?.addAcpAgent?.(config))) return false;
        await this.refresh(true);
        return true;
      },
      addBuiltIn(id: string): void {
        if (acpProviderRegistry.get(id) && !store._added().includes(id)) saveAdded([...store._added(), id]);
      },
      async remove(id: string): Promise<void> {
        if (acpProviderRegistry.get(id)) {
          saveAdded(store._added().filter((key) => key !== id));
        } else if (store.local && (await window.piKit?.removeAcpAgent?.(id))) {
          await this.refresh(true);
        }
      },
    };
  }),
  withHooks({
    onInit(store) {
      if (store.local && store._added().length && readStorage(ADDED_KEY) === null)
        writeStorage(ADDED_KEY, store._added().join(','));
      void store.refresh();
    },
  }),
);
export type AcpProvidersStore = InstanceType<typeof AcpProvidersStore>;
