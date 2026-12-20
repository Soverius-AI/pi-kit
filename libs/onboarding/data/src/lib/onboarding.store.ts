import { Language } from '@pi-kit/i18n';
import { computed, effect, inject, untracked } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';
import { ApiClient, isLocalExecution, errorMessage, setupReady, setupScratch, setupState, unwrap } from '@pi-kit/api';
import { ToastStore, UiStore, withLatestRequest } from '@pi-kit/data-access';
import type { ReadyResult } from '@pi-kit/protocol';
import { ProviderCardsStore, withPiSettings } from '@pi-kit/settings/api';
import { ThreadsStore } from '@pi-kit/threads/api';
import {
  EFFORT_LEVELS,
  onboardingSteps,
  type OnboardingStepId,
  modelOptionLabel,
  stepIndex,
  suggestedPrompts,
} from '@pi-kit/ui';

export type ReadyState =
  { phase: 'idle' } | { phase: 'checking'; model: string } | { phase: 'done'; result: ReadyResult };

/**
 * The desktop's Cloud path, a branch off the Welcome card: the Cloud step (Settings' Cloud link panel, rendered inline), then the success screen.
 * `origin` is the Cloud this computer is actually linked to, read from the bridge once linked; it is absent until that answer arrives.
 */
export type CloudPath = { phase: 'connect' } | { phase: 'connected'; origin?: string };

/** The current card in the local or Cloud setup path. */
export type OnboardingCard = OnboardingStepId | 'cloud' | 'cloud-done';

interface OnboardingState {
  step: OnboardingStepId;
  cloud: CloudPath | undefined;
  /** The folder card. */
  folderPath: string;
  folder: { phase: 'idle' | 'opening'; opened?: string; scratch: boolean; error?: string };
  /** The "pi is ready" check of the last card, and the thread the first prompt goes to. */
  ready: ReadyState;
  firstThread: string | undefined;
}

/**
 * First-run onboarding. The flow is one card at a time with a progress rail: Welcome (what was found, "Use my existing
 * pi setup"), Get a model (Radius, a subscription, an API key, a local model: the cards of `pk-get-model`), Pick defaults, Open a folder, First prompt. It opens
 * by itself on a first run or when no provider has a model (`shouldAutoOpen`), and with `/setup`; every step can be skipped. Signing in and the API-key workflow are
 * `SettingsStore` (the same calls as Settings › Providers); this store keeps pi's settings for the defaults and what is only the flow's: the step, the folder,
 * the readiness check. What detection found, the providers and models, the subscription picker and the local-server card are `ProviderCardsStore` (the `settings` domain: Settings › Providers
 * shows the same cards), which this store passes through so the flow's components read one store. The last step is not a card: the flow docks into a strip above the
 * real chat page, so the first prompt is typed into the real composer. On the desktop the Welcome card also branches into the Cloud path (`CloudPath`): Settings' Cloud
 * link panel inline, then a success screen whose Done ends the flow.
 */
export const OnboardingStore = signalStore(
  { providedIn: 'root' },
  withState<OnboardingState>({
    step: 'welcome',
    cloud: undefined,
    folderPath: '',
    folder: { phase: 'idle', scratch: false },
    ready: { phase: 'idle' },
    firstThread: undefined,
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
    // The rail: only Welcome until a path is chosen; then the local steps, or the Cloud step and its success screen.
    const path = computed(() => {
      const [welcome, ...local] = onboardingSteps(translate);
      const start = { ...welcome, sub: translate('onboarding.onboardingWindow.waysToGetStarted') };
      if (store.cloud())
        return [
          start,
          { id: 'cloud', title: translate('onboarding.onboardingWindow.connectToPiKitCloud'), sub: '' },
          { id: 'cloud-done', title: translate('onboarding.onboardingWindow.returnToYourBrowser'), sub: '' },
        ];
      return store.step() === 'welcome' ? [start] : [start, ...local];
    });
    const current = computed(() => path().findIndex((step) => step.id === card()));
    return {
      /** The flow is showing (the full-window cards, or at the last step the strip above the real chat page); `UiStore` is the switch, the first-run check and `/setup` flip it. */
      open: computed(() => ui.onboarding()),
      steps: computed(() =>
        path().map((s, i) => ({
          ...s,
          state: i < current() ? ('done' as const) : i === current() ? ('now' as const) : ('todo' as const),
        })),
      ),
      stepNumber: computed(() => current() + 1),
      /** The last step is shown as a strip over the real chat page, not as a card. */
      docked: computed(() => ui.onboarding() && store.step() === 'prompt'),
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
      detectError: cards.detectError,
      subscription: cards.subscription,
      localUrl: cards.localUrl,
      localOpen: cards.localOpen,
      local: cards.local,
      statuses: cards.statuses,
      subscriptions: cards.subscriptions,
      radius: cards.radius,
      servers: cards.servers,
      defaults: computed(() => {
        const s = store.settings();
        const list = models();
        const selected = list.find((m) => m.provider === s?.defaultProvider && m.id === s?.defaultModel);
        return {
          options: list.map((m) => ({ value: `${m.provider}/${m.id}`, label: modelOptionLabel(translate, m) })),
          selected: selected ? `${selected.provider}/${selected.id}` : '',
          reasoning: selected?.reasoning ?? false,
          effort: s?.defaultThinkingLevel ?? 'off',
          levels: selected?.reasoning ? [...EFFORT_LEVELS] : ['off'],
          pinned: s?.enabledModels ?? [],
          autoCompaction: s?.autoCompaction ?? true,
        };
      }),
      prompts: computed(() => suggestedPrompts(translate, store.folder().scratch)),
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

    const methods = {
      /** Looks at the machine again: detection, and pi's providers and models for the cards. */
      detect: (): Promise<void> => cards.detect(),

      /** The flow opened (`UiStore.onboarding` turned true): from its first card, with fresh facts. */
      async begin(): Promise<void> {
        patchState(store, {
          step: 'welcome',
          cloud: undefined,
          folder: { phase: 'idle', scratch: false },
          firstThread: undefined,
          ready: { phase: 'idle' },
        });
        await Promise.all([methods.detect(), store.loadSettings()]);
        if (store.subscription() === '' && store.subscriptions().length > 0)
          cards.setSubscription(store.subscriptions()[0].id);
      },

      go(step: OnboardingStepId): void {
        patchState(store, { step });
        if (step === 'defaults') void methods.prepareDefaults();
        if (step === 'prompt') void methods.enterPrompt();
      },
      next(): void {
        const at = stepIndex(translate, store.step());
        if (at < onboardingSteps(translate).length - 1) methods.go(onboardingSteps(translate)[at + 1].id);
      },
      back(): void {
        const at = stepIndex(translate, store.step());
        if (at > 0) patchState(store, { step: onboardingSteps(translate)[at - 1].id });
      },

      async skip(): Promise<void> {
        ui.closeOnboarding();
        await unwrap(setupState({ client: api.client, body: { state: 'skipped' } })).catch(() => undefined);
      },
      async finish(): Promise<void> {
        ui.closeOnboarding();
        patchState(store, { step: 'welcome', cloud: undefined });
        await unwrap(setupState({ client: api.client, body: { state: 'completed' } })).catch(() => undefined);
      },
      /** "Use my existing pi setup": the model step is done, so the flow goes on with the defaults, the folder and the first prompt; Skip ends it. */
      useExisting(): void {
        methods.go('defaults');
      },

      // ---- Connect to pi-kit Cloud (the desktop's Welcome card)

      /** "Connect to pi-kit Cloud": the Welcome card gives way to the Cloud step, which renders Settings' Cloud link panel inline. Nothing is linked yet. */
      startCloud(): void {
        patchState(store, { cloud: { phase: 'connect' } });
      },
      /** Back from the Cloud step: the Welcome card again, nothing linked. */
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
      setSubscription: (id: string): void => cards.setSubscription(id),
      signInRadius: (): Promise<void> => cards.signInRadius(),
      signInSubscription: (): Promise<void> => cards.signInSubscription(),
      addKey: (): void => cards.addKey(),
      setLocalUrl: (url: string): void => cards.setLocalUrl(url),
      toggleLocal: (): void => cards.toggleLocal(),
      testLocal: (): Promise<void> => cards.testLocal(),
      saveLocal: (baseUrl: string, models?: string[]): Promise<void> => cards.saveLocal(baseUrl, models),

      // ---- Pick defaults

      /** Entering the card: when pi has no usable default, the first model of what was just added becomes it, so the page never shows an empty choice. The models are the ones the cards just loaded. */
      async prepareDefaults(): Promise<void> {
        const first = store.models().find((m) => m.provider !== 'pi');
        if (!store.defaults().selected && first)
          await store.patch({ defaultModel: { provider: first.provider, modelId: first.id } });
      },
      chooseModel(value: string): Promise<void> {
        const [provider, ...rest] = value.split('/');
        return store.patch({ defaultModel: { provider, modelId: rest.join('/') } });
      },
      chooseEffort(level: string): Promise<void> {
        return store.patch({ defaultThinkingLevel: level });
      },
      /** The pinned models ⌘⇧M cycles; none checked puts every model in the cycle. */
      togglePinned(value: string, on: boolean): Promise<void> {
        const now = store.defaults().pinned;
        const next = on ? [...now.filter((p) => p !== value), value] : now.filter((p) => p !== value);
        return store.patch({ enabledModels: next.length > 0 ? next : null });
      },
      setCompaction(on: boolean): Promise<void> {
        return store.patch({ autoCompaction: on });
      },

      // ---- Open a folder

      setFolderPath(path: string): void {
        patchState(store, { folderPath: path });
      },
      /** The native picker (the desktop app); a browser types the path instead. */
      async chooseFolder(): Promise<void> {
        const picked = isLocalExecution() ? await window.piKit?.showOpenDialog?.() : undefined;
        if (picked) {
          patchState(store, { folderPath: picked });
          await methods.openFolder();
        }
      },
      async openFolder(): Promise<void> {
        const path = store.folderPath().trim();
        if (!path) return;
        patchFolder({ phase: 'opening', error: undefined });
        try {
          await threads.openWorkspace(path);
          patchFolder({ phase: 'idle', opened: path, scratch: false });
        } catch (error) {
          patchFolder({ phase: 'idle', error: errorMessage(error) });
        }
      },
      /** "Start with a scratch folder": an empty folder in pi-kit's data folder, nothing of the person's. */
      async useScratch(): Promise<void> {
        patchFolder({ phase: 'opening', error: undefined });
        try {
          const { path } = await unwrap(setupScratch({ client: api.client }));
          await threads.openWorkspace(path);
          patchState(store, { folderPath: path });
          patchFolder({ phase: 'idle', opened: path, scratch: true });
        } catch (error) {
          patchFolder({ phase: 'idle', error: errorMessage(error) });
        }
      },

      // ---- First prompt

      /** Opens a thread in the folder (the real chat page shows it) and asks pi once whether the model answers. */
      async enterPrompt(): Promise<void> {
        const cwd = store.folder().opened;
        try {
          if (cwd && !store.firstThread()) {
            const thread = await threads.create(cwd);
            if (thread) {
              patchState(store, { firstThread: thread.id });
              threads.select(thread.id);
            }
          } else if (store.firstThread()) threads.select(store.firstThread());
        } catch (error) {
          toasts.show(
            'error',
            translate('onboarding.onboardingStore.couldNotOpenAThread', { value1: errorMessage(error) }),
          );
        }
        await methods.checkReady();
      },
      /** "pi is ready": one cheap request through the default model. */
      async checkReady(): Promise<void> {
        const d = store.defaults();
        const [provider, ...rest] = d.selected.split('/');
        if (!d.selected)
          return patchState(store, {
            ready: {
              phase: 'done',
              result: {
                ok: false,
                model: '',
                message: translate('onboarding.onboardingStore.noDefaultModelIsChosenYet'),
                ms: 0,
              },
            },
          });
        patchState(store, { ready: { phase: 'checking', model: d.selected } });
        try {
          patchState(store, {
            ready: {
              phase: 'done',
              result: await unwrap(setupReady({ client: api.client, body: { provider, modelId: rest.join('/') } })),
            },
          });
        } catch (error) {
          patchState(store, {
            ready: { phase: 'done', result: { ok: false, model: d.selected, message: errorMessage(error), ms: 0 } },
          });
        }
      },
      /** A suggested prompt goes into the real composer; the person sends it. */
      usePrompt(text: string): void {
        ui.setComposerText(text);
        ui.focusComposer();
      },
    };
    return methods;
  }),
  withHooks({
    onInit(store) {
      const ui = inject(UiStore);
      let wasOpen = false;
      // The flow starts from its first card each time it opens (also when this store was only created because it opened).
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
