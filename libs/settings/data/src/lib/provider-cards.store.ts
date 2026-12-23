import { Language } from '@pi-kit/i18n';
import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import {
  ApiClient,
  errorMessage,
  setupDetect,
  setupOpenAiEndpoint,
  setupSaveOpenAiEndpoint,
  setupSaveLocal,
  setupTestLocal,
  unwrap,
} from '@pi-kit/api';
import {
  localProviderId,
  type OpenAiEndpoint,
  type SaveOpenAiEndpoint,
  type LocalServer,
  type LocalTestResult,
  type SetupInfo,
} from '@pi-kit/protocol';
import { withLatestRequest } from '@pi-kit/data-access';
import { cardStatuses } from '@pi-kit/ui';
import { withModelList } from './settings/with-model-list';
import { withProviderList } from './settings/with-provider-list';
import { SettingsStore } from './settings.store';

interface ProviderCardsState {
  info: SetupInfo | undefined;
  detecting: boolean;
  detectError: string | undefined;
  /** The provider chosen in the sign-in picker. */
  account: string;
  /** The local server controls: the address field, the last test, and what is being done. */
  localUrl: string;
  local: {
    phase: 'idle' | 'testing' | 'saving';
    result?: LocalTestResult;
    error?: string;
    saved?: { provider: string; models: number };
  };
}

/**
 * The state behind `pk-get-model`, the ways to get a model on the onboarding's "Connect a model" screen, and behind the detected local servers of
 * Settings › Providers and its “Add a provider” wizard. It is here because both domains use it and only `settings` may own it. What detection found on this machine, the sign-in
 * picker, the local-server controls; signing in and the API-key workflow are `SettingsStore` (the same calls as Settings › Providers). `OnboardingStore` reads this store for the
 * flow's own steps.
 */
export const ProviderCardsStore = signalStore(
  { providedIn: 'root' },
  withState<ProviderCardsState>({
    info: undefined,
    detecting: false,
    detectError: undefined,
    account: '',
    localUrl: '',
    local: { phase: 'idle' },
  }),
  withLatestRequest(),
  withProviderList(),
  withModelList(),
  withComputed((store) => {
    const translate = inject(Language).t;
    const providers = computed(() => store.providers() ?? []);
    const models = computed(() => store.models() ?? []);
    return {
      statuses: computed(() => cardStatuses(translate, providers(), models())),
      /** The providers a person can sign in to (pi's OAuth and device flows), in pi's order; none is singled out. */
      accounts: computed(() => providers().filter((p) => p.methods.includes('oauth'))),
      servers: computed<LocalServer[]>(() => store.info()?.localServers ?? []),
    };
  }),
  withMethods((store) => {
    const translate = inject(Language).t;
    const api = inject(ApiClient);
    const settings = inject(SettingsStore);

    const patchLocal = (patch: Partial<ProviderCardsState['local']>): void =>
      patchState(store, (s) => ({ local: { ...s.local, ...patch } }));

    const readMachine = async (): Promise<void> => {
      patchState(store, { detecting: true, detectError: undefined });
      try {
        const info = await unwrap(setupDetect({ client: api.client, signal: undefined }));
        patchState(store, (s) => ({
          info,
          detecting: false,
          localUrl: s.localUrl || info.localServers[0]?.baseUrl || '',
        }));
      } catch (error) {
        patchState(store, { detecting: false, detectError: errorMessage(error) });
      }
    };

    const methods = {
      /** Looks at the machine again: detection, and pi's providers and models for the cards. */
      async detect(): Promise<void> {
        await Promise.all([
          readMachine(),
          store.loadProviders().then(() => {
            const providers = store.providers();
            if (providers) settings.showProviders(providers);
          }),
          store.loadModels(),
        ]);
      },

      setAccount(id: string): void {
        patchState(store, { account: id });
      },
      /** "Sign in" for the provider in the picker: pi's own sign-in, as in Settings › Providers. */
      signInAccount(): Promise<void> {
        const id = store.account();
        return id ? settings.login(id, 'oauth') : Promise.resolve();
      },
      addKey(): void {
        settings.openKeyWorkflow();
      },

      /** The flow starts its local controls from nothing: no test, no earlier save. */
      resetLocal(): void {
        patchState(store, { local: { phase: 'idle' } });
      },
      loadEndpoint(provider: string, signal: AbortSignal): Promise<OpenAiEndpoint> {
        return unwrap(setupOpenAiEndpoint({ client: api.client, path: { provider }, signal }));
      },
      async saveEndpoint(body: SaveOpenAiEndpoint, signal: AbortSignal): Promise<OpenAiEndpoint> {
        const saved = await unwrap(setupSaveOpenAiEndpoint({ client: api.client, body, signal }));
        await settings.providersChanged();
        return saved;
      },
      setLocalUrl(url: string): void {
        patchState(store, { localUrl: url, local: { phase: 'idle' } });
      },
      /** "Test connection": what the address serves, with the models it lists. */
      async testLocal(): Promise<void> {
        const url = store.localUrl().trim();
        if (!url) return;
        patchLocal({ phase: 'testing', error: undefined, result: undefined });
        try {
          const result = await unwrap(setupTestLocal({ client: api.client, body: { baseUrl: url } }));
          patchLocal({
            phase: 'idle',
            result,
            ...(result.ok ? {} : { error: result.error ?? translate('settings.providerCardsStore.itDidNotAnswer') }),
          });
        } catch (error) {
          patchLocal({ phase: 'idle', error: errorMessage(error) });
        }
      },
      /** Writes the server into pi's `models.json` and reads pi's models again. A detected server needs no test first (the backend tests it). */
      async saveLocal(baseUrl: string, models?: string[]): Promise<void> {
        patchLocal({ phase: 'saving', error: undefined });
        try {
          const ids = models ?? (await unwrap(setupTestLocal({ client: api.client, body: { baseUrl } }))).models;
          if (ids.length === 0) throw new Error(translate('settings.providerCardsStore.theServerListsNoModelLoadOne'));
          const kind = store.servers().find((s) => s.baseUrl === baseUrl)?.kind ?? store.local().result?.kind;
          const saved = await unwrap(
            setupSaveLocal({ client: api.client, body: { provider: localProviderId(kind), baseUrl, models: ids } }),
          );
          patchLocal({ phase: 'idle', saved: { provider: saved.provider, models: saved.models } });
          await Promise.all([settings.providersChanged(), readMachine()]);
        } catch (error) {
          patchLocal({ phase: 'idle', error: errorMessage(error) });
        }
      },
    };
    return methods;
  }),
);
export type ProviderCardsStore = InstanceType<typeof ProviderCardsStore>;
