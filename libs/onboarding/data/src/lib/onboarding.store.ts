import { Language } from '@pi-kit/i18n';
import { computed, effect, inject, untracked } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';
import { ApiClient, isLocalExecution, errorMessage, setupScratch, setupState, unwrap } from '@pi-kit/api';
import { ToastStore, UiStore, withLatestRequest } from '@pi-kit/data-access';
import { ProviderCardsStore, withPiSettings } from '@pi-kit/settings/api';
import { ThreadsStore } from '@pi-kit/threads/api';
import { modelOptionLabel } from '@pi-kit/ui';

/** The two screens of the local path: connect a model, then choose a folder. Opening the folder ends in the ordinary chat. */
export type OnboardingStepId = 'connect' | 'folder';

/**
 * The desktop's Cloud path, a branch off the connect screen: the Cloud step (Settings' Cloud link panel, rendered inline), then the success screen.
 * `origin` is the Cloud this computer is actually linked to, read from the bridge once linked; it is absent until that answer arrives.
 */
export type CloudPath = { phase: 'connect' } | { phase: 'connected'; origin?: string };

/** The current card in the local or Cloud setup path. */
export type OnboardingCard = OnboardingStepId | 'cloud' | 'cloud-done';

interface OnboardingState {
  step: OnboardingStepId;
  loading: boolean;
  closing: boolean;
  cloud: CloudPath | undefined;
  /** The folder card. */
  folderPath: string;
  folder: { phase: 'idle' | 'opening'; error?: string };
}

/**
 * "Connect a model" gets a provider through the cards or reuses the model pi already has; "Choose a folder" opens the first chat, and the flow is over.
 * A machine that already answers lands on the folder screen with its model named; "Change" leads back. Desktop can instead link to Cloud and return to
 * the browser. The Settings stores own credentials and the default model; everything else about models lives in Settings, not here.
 */
export const OnboardingStore = signalStore(
  { providedIn: 'root' },
  withState<OnboardingState>({
    step: 'connect',
    loading: true,
    closing: false,
    cloud: undefined,
    folderPath: '',
    folder: { phase: 'idle' },
  }),
  withLatestRequest(),
  withPiSettings(),
  withComputed((store) => {
    const translate = inject(Language).t;
    const cards = inject(ProviderCardsStore);
    const ui = inject(UiStore);
    const models = computed(() => cards.models() ?? []);
    const card = computed((): OnboardingCard => {
      const cloud = store.cloud();
      return cloud?.phase === 'connected' ? 'cloud-done' : cloud ? 'cloud' : store.step();
    });
    return {
      open: computed(() => ui.onboarding()),
      saving: computed(() => store._piSettings().slice.edits().size > 0),
      card,
      /** The host of the Cloud this computer got linked to (`cloud.pi-kit.dev`), for the success screen; empty until the bridge answered. */
      cloudHost: computed(() => {
        const cloud = store.cloud();
        return cloud?.phase === 'connected' && cloud.origin ? new URL(cloud.origin).host : '';
      }),
      providers: cards.providers,
      models,
      /** A model can be used right now: the cards' work is done. */
      hasModel: computed(() => models().length > 0),
      // The provider cards' state (`ProviderCardsStore`).
      info: cards.info,
      detecting: cards.detecting,
      detectError: computed(
        () => cards.detectError() || cards.modelsError() || cards.providersError() || store.settingsError(),
      ),
      account: cards.account,
      accounts: cards.accounts,
      localUrl: cards.localUrl,
      local: cards.local,
      statuses: cards.statuses,
      servers: cards.servers,
      /**
       * The model pi answers with: its saved default, or (with none saved) the first real model found, suggested on screen and written only when the
       * person goes on. `options` are every model, for "Change".
       */
      model: computed(() => {
        const s = store.settings();
        const list = models();
        const saved = list.find((m) => m.provider === s?.defaultProvider && m.id === s?.defaultModel);
        const selected = saved ?? list.find((m) => m.provider !== 'pi' && !m.virtual);
        return {
          options: list.map((m) => ({ value: `${m.provider}/${m.id}`, label: modelOptionLabel(translate, m) })),
          hasDefault: !!saved,
          selected: selected ? `${selected.provider}/${selected.id}` : '',
          name: selected?.name ?? '',
          provider: selected?.provider ?? '',
        };
      }),
    };
  }),
  withMethods((store) => {
    const translate = inject(Language).t;
    const api = inject(ApiClient);
    const cards = inject(ProviderCardsStore);
    const threads = inject(ThreadsStore);
    const ui = inject(UiStore);
    const toasts = inject(ToastStore);

    const patchFolder = (patch: Partial<OnboardingState['folder']>): void =>
      patchState(store, (s) => ({ folder: { ...s.folder, ...patch } }));

    // An immediate reload can cancel the state write if we dismiss setup first.
    // Always leave an escape when the local backend is unavailable.
    const close = async (state: 'skipped' | 'completed'): Promise<void> => {
      if (store.closing()) return;
      patchState(store, { closing: true });
      await unwrap(setupState({ client: api.client, body: { state }, signal: AbortSignal.timeout(3000) })).catch(
        () => undefined,
      );
      ui.closeOnboarding();
      patchState(store, { closing: false, step: 'connect', cloud: undefined });
    };

    const methods = {
      async detect(): Promise<void> {
        patchState(store, { loading: true });
        try {
          await Promise.all([cards.detect(), store.loadSettings()]);
          const accounts = store.accounts();
          if (!accounts.some((p) => p.id === store.account())) cards.setAccount('');
        } finally {
          patchState(store, { loading: false });
        }
      },

      /** Each opening starts over with fresh facts. A machine that already has a model skips to the folder, where the model is named. */
      async begin(): Promise<void> {
        patchState(store, { step: 'connect', cloud: undefined, folderPath: '', folder: { phase: 'idle' } });
        cards.resetLocal();
        cards.setAccount('');
        await methods.detect();
        if (store.model().hasDefault && !store.detectError() && store.card() === 'connect' && store.open())
          patchState(store, { step: 'folder' });
      },

      /** pi's default model, saved if it has none yet (the one on screen); a default pi already has is never replaced here. */
      async ensureDefault(): Promise<boolean> {
        const { selected, hasDefault } = store.model();
        if (store.settingsError()) return false;
        if (hasDefault) return true;
        if (!selected) return false;
        await methods.chooseModel(selected);
        return store.model().hasDefault;
      },
      /** "Choose a folder" on the connect screen. */
      async continueToFolder(): Promise<void> {
        if (store.loading() || store.saving()) return;
        if (!(await methods.ensureDefault())) return;
        if (store.card() === 'connect') patchState(store, { step: 'folder' });
      },
      /** "Change" on the folder screen: the connect screen, with the model named and the ways to add another provider. */
      back(): void {
        patchState(store, { step: 'connect' });
      },

      skip: (): Promise<void> => close('skipped'),
      finish: (): Promise<void> => close('completed'),

      // ---- Connect to pi-kit Cloud (the desktop's connect screen)

      /** "Connect to pi-kit Cloud": the connect screen gives way to the Cloud step, which renders Settings' Cloud link panel inline. Nothing is linked yet. */
      startCloud(): void {
        patchState(store, { cloud: { phase: 'connect' } });
      },
      /** Back from the Cloud step: the connect screen again, nothing linked. */
      leaveCloud(): void {
        patchState(store, { cloud: undefined });
      },
      /** The panel linked this computer: the success screen at once, then the Cloud it is actually linked to, from the bridge (never a saved address). */
      async cloudLinked(): Promise<void> {
        patchState(store, { cloud: { phase: 'connected' } });
        const link = await window.piKit?.getCloudLink?.()?.catch(() => null);
        if (store.cloud()?.phase === 'connected')
          patchState(store, { cloud: { phase: 'connected', origin: link?.origin } });
      },
      /** "Open pi-kit Cloud" on the success screen: the linked Cloud, in the desktop's separate Cloud session. */
      async openCloud(): Promise<void> {
        const cloud = store.cloud();
        if (cloud?.phase !== 'connected' || !cloud.origin) return;
        try {
          await window.piKit?.openCloudWorkspace?.(cloud.origin);
        } catch {
          toasts.show('error', translate('onboarding.onboardingStore.couldNotOpenPiKitCloud'));
        }
      },

      // ---- Get a model

      // The cards' own logic is `ProviderCardsStore`.
      setAccount: (id: string): void => cards.setAccount(id),
      signInAccount: (): Promise<void> => cards.signInAccount(),
      addKey: (): void => cards.addKey(),
      setLocalUrl: (url: string): void => cards.setLocalUrl(url),
      testLocal: (): Promise<void> => cards.testLocal(),
      saveLocal: (baseUrl: string, models?: string[]): Promise<void> => cards.saveLocal(baseUrl, models),

      /** "Change" on the connect screen: pi's default model, from its own list. */
      chooseModel(value: string): Promise<void> {
        const [provider, ...rest] = value.split('/');
        return store.patch({ defaultModel: { provider, modelId: rest.join('/') } });
      },

      // ---- Open a folder

      setFolderPath(path: string): void {
        patchState(store, { folderPath: path });
      },
      /** Picking a folder, submitting a path and choosing scratch all end in the ordinary chat. */
      async chooseFolder(): Promise<void> {
        if (!isLocalExecution() || store.folder().phase === 'opening') return;
        patchFolder({ phase: 'opening', error: undefined });
        let picked: string | undefined;
        try {
          picked = await window.piKit?.showOpenDialog?.();
        } catch (error) {
          patchFolder({ error: errorMessage(error) });
        } finally {
          patchFolder({ phase: 'idle' });
        }
        if (!picked) return;
        methods.setFolderPath(picked);
        await methods.openFolder();
      },
      /** Opens the folder as a project with a first thread selected, and the flow is complete: what is left is the real chat. */
      async openFolder(scratch = false): Promise<void> {
        const typed = store.folderPath().trim();
        if (store.folder().phase === 'opening' || (!scratch && !typed)) return;
        patchFolder({ phase: 'opening', error: undefined });
        try {
          if (!(await methods.ensureDefault())) {
            methods.back();
            return;
          }
          const path = scratch ? (await unwrap(setupScratch({ client: api.client }))).path : typed;
          await threads.openWorkspace(path);
          patchState(store, { folderPath: path });
          const thread = await threads.create(path);
          if (!thread) throw new Error(translate('onboarding.onboardingStore.couldNotOpenAThread', { value1: path }));
          threads.select(thread.id);
          await methods.finish();
        } catch (error) {
          patchFolder({ error: errorMessage(error) });
        } finally {
          patchFolder({ phase: 'idle' });
        }
      },
    };
    return methods;
  }),
  withHooks({
    onInit(store) {
      const ui = inject(UiStore);
      let wasOpen = false;
      // The flow starts from its first screen each time it opens (also when this store was only created because it opened).
      effect(() => {
        const open = ui.onboarding();
        untracked(() => {
          if (open && !wasOpen) void store.begin();
          wasOpen = open;
        });
      });
    },
  }),
);
export type OnboardingStore = InstanceType<typeof OnboardingStore>;
