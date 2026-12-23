import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  provideMockApi,
  settingsModels,
  settingsPatch,
  settingsProviders,
  settingsValues,
  setupDetect,
  setupSaveLocal,
  setupScratch,
  setupState,
  setupTestLocal,
} from '@pi-kit/api';
import { ToastStore, UiStore } from '@pi-kit/data-access';
import type { PiSettings, ProviderInfo, SettingsModel, SetupInfo } from '@pi-kit/protocol';
import { SettingsStore } from '@pi-kit/settings/api';
import { ThreadsStore } from '@pi-kit/threads/api';
import { OnboardingLaunch } from './onboarding-launch';
import { OnboardingStore } from './onboarding.store';

const info = (over: Partial<SetupInfo> = {}): SetupInfo => ({
  os: { platform: 'darwin', arch: 'arm64', release: '25' },
  pi: { version: '1.3.0', source: 'bundled' },
  pathPi: { found: false },
  agentDir: {
    path: '/home/a/.pi/agent',
    exists: false,
    auth: [],
    hasModelsJson: false,
    hasSettings: false,
    sessionCount: 0,
  },
  providers: [],
  localServers: [
    {
      kind: 'llama-swap',
      name: 'llama-swap or llama.cpp',
      baseUrl: 'http://127.0.0.1:8080/v1',
      models: ['gemma', 'llama'],
    },
  ],
  needsSetup: true,
  existingSetupWorks: false,
  autoOpenOff: false,
  ...over,
});

const model = (provider: string, id: string, reasoning = false) => ({
  provider,
  id,
  name: id,
  reasoning,
  available: true,
  contextWindow: 100_000,
});

const provider = (over: Partial<ProviderInfo> & Pick<ProviderInfo, 'id' | 'name' | 'methods'>): ProviderInfo => ({
  configured: false,
  stored: false,
  ...over,
});

describe('OnboardingStore', () => {
  let values: PiSettings;
  let models: SettingsModel[];
  let providers: ProviderInfo[];
  const api = {
    detect: vi.fn(async () => info()),
    setState: vi.fn(async (state: string) => ({ state, at: 1 })),
    testLocal: vi.fn(async (baseUrl: string) => ({
      ok: true,
      kind: 'llama-swap' as const,
      baseUrl,
      models: ['gemma', 'llama'],
    })),
    saveLocal: vi.fn(async (provider: string, _url: string, models: string[]) => ({
      provider,
      models: models.length,
      path: '/m.json',
    })),
    scratch: vi.fn(async () => ({ path: '/data/scratch/try-1' })),
    values: vi.fn(async () => values),
    patch: vi.fn(
      async ({
        defaultModel,
        ...patch
      }: Partial<Omit<PiSettings, 'defaultModel'>> & { defaultModel?: { provider: string; modelId: string } }) =>
        (values = {
          ...values,
          ...patch,
          ...(defaultModel && { defaultProvider: defaultModel.provider, defaultModel: defaultModel.modelId }),
        }),
    ),
    providers: vi.fn(async () => providers),
    models: vi.fn(async () => models),
  };
  const settings = {
    save: vi.fn(<T>(work: () => Promise<T>) => work().catch(() => undefined)),
    markReload: vi.fn(),
    providersChanged: vi.fn(async () => undefined),
    showProviders: vi.fn(),
    onProvidersChanged: () => () => undefined,
    login: vi.fn(async () => undefined),
    openKeyWorkflow: vi.fn(),
  };
  const threads = {
    selected: signal<{ id: string; cwd: string } | undefined>(undefined),
    workspace: signal(undefined),
    openWorkspace: vi.fn(async () => undefined),
    create: vi.fn(async (cwd: string) => ({ id: 't-1', cwd })),
    select: vi.fn(),
  };

  const make = () => {
    const store = TestBed.inject(OnboardingStore);
    TestBed.tick();
    return store;
  };
  const given = async (store: OnboardingStore, list: SettingsModel[], current: Partial<PiSettings> = {}) => {
    models = list;
    values = { ...values, ...current };
    await Promise.all([store.detect(), store.loadSettings()]);
  };

  beforeEach(() => {
    values = {
      defaultProvider: null,
      defaultModel: null,
      defaultThinkingLevel: null,
      autoCompaction: true,
      enabledModels: null,
    } as never;
    models = [];
    providers = [];
    threads.selected.set(undefined);
    for (const fn of [
      ...Object.values(api),
      settings.save,
      settings.markReload,
      settings.providersChanged,
      settings.showProviders,
      settings.login,
      settings.openKeyWorkflow,
      threads.openWorkspace,
      threads.create,
      threads.select,
    ])
      (fn as ReturnType<typeof vi.fn>).mockClear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: SettingsStore, useValue: settings },
        { provide: ThreadsStore, useValue: threads },
        ...provideMockApi([
          [setupDetect, api.detect, (o) => [o.signal]],
          [setupState, api.setState, (o) => [o.body?.['state']]],
          [setupTestLocal, api.testLocal, (o) => [o.body?.['baseUrl']]],
          [setupSaveLocal, api.saveLocal, (o) => [o.body?.['provider'], o.body?.['baseUrl'], o.body?.['models']]],
          [setupScratch, api.scratch, () => []],
          [settingsValues, api.values, () => []],
          [settingsPatch, api.patch, (o) => [o.body]],
          [settingsProviders, api.providers, () => []],
          [settingsModels, api.models, () => []],
        ]),
      ],
    });
  });

  it('does not reopen completed Cloud setup without a local model unless the computer is unlinked', async () => {
    const previous = window.piKit;
    const getCloudLink = vi
      .fn()
      .mockResolvedValueOnce({ origin: 'https://cloud.example.com', id: 'linked' })
      .mockResolvedValueOnce(null);
    window.piKit = { getBackendUrl: async () => '', getCloudLink };
    try {
      const completed = info({ onboarding: { state: 'completed', at: 1 } });
      api.detect.mockResolvedValueOnce(completed).mockResolvedValueOnce(completed);
      const launch = TestBed.inject(OnboardingLaunch);
      const ui = TestBed.inject(UiStore);
      await launch.check();
      expect(ui.onboarding()).toBe(false);
      await launch.check();
      expect(ui.onboarding()).toBe(true);
    } finally {
      window.piKit = previous;
    }
  });

  it('starts on the connect screen with fresh facts when the switch turns on and nothing has a model', async () => {
    const store = make();
    expect(store.open()).toBe(false);
    TestBed.inject(UiStore).openOnboarding();
    TestBed.tick();
    await vi.waitFor(() => expect(store.loading()).toBe(false));
    expect(store.open()).toBe(true);
    expect(store.step()).toBe('connect');
    expect(store.hasModel()).toBe(false);
    expect(api.detect).toHaveBeenCalledOnce();
    expect(api.values).toHaveBeenCalledOnce();
    expect(api.models).toHaveBeenCalledOnce();
    expect(store.servers()).toHaveLength(1);
    // The address field starts with the first server found.
    expect(store.localUrl()).toBe('http://127.0.0.1:8080/v1');
  });

  it('lands on the folder screen when pi already answers, names its model, and "Change" leads back without writing anything', async () => {
    models = [model('pi', 'virtual'), model('llama-swap', 'gemma')];
    values = { ...values, defaultProvider: 'llama-swap', defaultModel: 'gemma' };
    const store = make();
    TestBed.inject(UiStore).openOnboarding();
    TestBed.tick();
    await vi.waitFor(() => expect(store.step()).toBe('folder'));
    expect(store.model()).toMatchObject({ name: 'gemma', provider: 'llama-swap', hasDefault: true });
    expect(store.model().options).toHaveLength(2);
    store.back();
    expect(store.card()).toBe('connect');
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('suggests a model without saving it until the person goes on, then shows the folder screen', async () => {
    const store = make();
    await given(store, [model('pi', 'virtual'), model('p', 'example')]);
    expect(store.model()).toMatchObject({ selected: 'p/example', name: 'example', hasDefault: false });
    expect(api.patch).not.toHaveBeenCalled();
    await store.continueToFolder();
    expect(api.patch).toHaveBeenCalledExactlyOnceWith({ defaultModel: { provider: 'p', modelId: 'example' } });
    expect(store.card()).toBe('folder');
    store.back();
    expect(store.card()).toBe('connect');
    await store.continueToFolder();
    expect(api.patch).toHaveBeenCalledOnce();
  });

  it('does not continue with a missing model or after a failed save', async () => {
    const store = make();
    await given(store, []);
    await store.continueToFolder();
    expect(store.card()).toBe('connect');
    await given(store, [model('p', 'example')]);
    api.patch.mockRejectedValueOnce(new Error('read only'));
    await store.continueToFolder();
    expect(store.card()).toBe('connect');
    expect(store.model().hasDefault).toBe(false);
  });

  it('shows a replacement for an unavailable saved model and keeps the previous setting on skip', async () => {
    models = [model('other', 'replacement')];
    values = { ...values, defaultProvider: 'missing', defaultModel: 'old' };
    const store = make();
    TestBed.inject(UiStore).openOnboarding();
    TestBed.tick();
    await vi.waitFor(() => expect(store.loading()).toBe(false));
    expect(store.card()).toBe('connect');
    expect(store.model().hasDefault).toBe(false);
    expect(store.model().selected).toBe('other/replacement');
    await store.skip();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('keeps setup open and creates no scratch folder if the default cannot be saved', async () => {
    const store = make();
    await given(store, [model('p', 'example')]);
    api.patch.mockRejectedValueOnce(new Error('read only'));
    await store.openFolder(true);
    expect(store.card()).toBe('connect');
    expect(api.scratch).not.toHaveBeenCalled();
    expect(threads.create).not.toHaveBeenCalled();
    expect(api.setState).not.toHaveBeenCalled();
  });

  it('records only the first close request while the backend is saving', async () => {
    const store = make();
    const ui = TestBed.inject(UiStore);
    ui.openOnboarding();
    const pending = store.skip();
    expect(store.closing()).toBe(true);
    expect(ui.onboarding()).toBe(true);
    await Promise.all([pending, store.skip(), store.finish()]);
    expect(api.setState).toHaveBeenCalledExactlyOnceWith('skipped');
    expect(store.closing()).toBe(false);
    expect(ui.onboarding()).toBe(false);
  });

  it('skipping and finishing close the flow and record which it was', async () => {
    const store = make();
    const ui = TestBed.inject(UiStore);
    ui.openOnboarding();
    await store.skip();
    expect(ui.onboarding()).toBe(false);
    expect(api.setState).toHaveBeenLastCalledWith('skipped');
    ui.openOnboarding();
    await given(store, [model('p', 'm')], { defaultProvider: 'p', defaultModel: 'm' });
    await store.continueToFolder();
    expect(ui.onboarding()).toBe(true);
    expect(store.step()).toBe('folder');
    await store.finish();
    expect(ui.onboarding()).toBe(false);
    expect(store.step()).toBe('connect');
    expect(api.setState).toHaveBeenLastCalledWith('completed');
  });

  it('branches the connect screen into the Cloud path, names the Cloud actually linked, opens it through the bridge and ends with Done', async () => {
    const previous = window.piKit;
    const link = { origin: 'https://cloud.example.com:8443', id: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f' };
    const getCloudLink = vi.fn().mockResolvedValue(link);
    const openCloudWorkspace = vi.fn().mockResolvedValue(undefined);
    window.piKit = { getBackendUrl: async () => '', getCloudLink, openCloudWorkspace };
    try {
      const store = make();
      const ui = TestBed.inject(UiStore);
      ui.openOnboarding();
      expect(store.card()).toBe('connect');
      store.startCloud();
      expect(store.card()).toBe('cloud');
      expect(store.step()).toBe('connect');
      store.leaveCloud();
      expect(store.card()).toBe('connect');
      store.startCloud();
      // Nothing opens before the bridge answered which Cloud this computer is linked to.
      const linked = store.cloudLinked();
      expect(store.card()).toBe('cloud-done');
      expect(store.cloudHost()).toBe('');
      await store.openCloud();
      expect(openCloudWorkspace).not.toHaveBeenCalled();
      await linked;
      expect(store.cloudHost()).toBe('cloud.example.com:8443');
      await store.openCloud();
      expect(openCloudWorkspace).toHaveBeenCalledExactlyOnceWith(link.origin);
      openCloudWorkspace.mockRejectedValueOnce(new Error('No window'));
      await store.openCloud();
      expect(TestBed.inject(ToastStore).items().at(-1)).toMatchObject({ level: 'error' });
      await store.finish();
      expect(ui.onboarding()).toBe(false);
      expect(store.cloud()).toBeUndefined();
      expect(store.card()).toBe('connect');
      expect(api.setState).toHaveBeenLastCalledWith('completed');
    } finally {
      window.piKit = previous;
    }
  });

  it('adds a detected local server under the name of its product, with every model it lists, and reads pi’s models again', async () => {
    const store = make();
    await store.detect();
    await store.saveLocal('http://127.0.0.1:8080/v1');
    expect(api.saveLocal).toHaveBeenCalledWith('llama-swap', 'http://127.0.0.1:8080/v1', ['gemma', 'llama']);
    expect(store.local().saved).toEqual({ provider: 'llama-swap', models: 2 });
    expect(settings.providersChanged).toHaveBeenCalled();
  });

  it('says so when a server lists no model, and writes nothing', async () => {
    api.testLocal.mockResolvedValueOnce({ ok: true, kind: 'openai', baseUrl: 'http://box:9/v1', models: [] } as never);
    const store = make();
    await store.saveLocal('http://box:9/v1');
    expect(api.saveLocal).not.toHaveBeenCalled();
    expect(store.local().error).toMatch(/lists no model/);
  });

  it('tests an address and keeps the answer, or the reason it did not answer', async () => {
    const store = make();
    store.setLocalUrl('127.0.0.1:8080');
    await store.testLocal();
    expect(api.testLocal).toHaveBeenCalledWith('127.0.0.1:8080');
    expect(store.local().result?.models).toEqual(['gemma', 'llama']);
    api.testLocal.mockResolvedValueOnce({
      ok: false,
      baseUrl: 'http://127.0.0.1:9/v1',
      models: [],
      error: 'Nothing is listening there.',
    } as never);
    store.setLocalUrl('127.0.0.1:9');
    await store.testLocal();
    expect(store.local().error).toBe('Nothing is listening there.');
  });

  it('picks a default model when pi has none, never when it has one, and splits provider and id at the first slash', async () => {
    const store = make();
    await given(store, [model('openrouter', 'anthropic/claude-5'), model('llama-swap', 'gemma')]);
    await store.continueToFolder();
    expect(api.patch).toHaveBeenCalledWith({
      defaultModel: { provider: 'openrouter', modelId: 'anthropic/claude-5' },
    });
    api.patch.mockClear();
    await given(store, [model('openrouter', 'anthropic/claude-5'), model('llama-swap', 'gemma')], {
      defaultProvider: 'llama-swap',
      defaultModel: 'gemma',
    });
    await store.continueToFolder();
    expect(api.patch).not.toHaveBeenCalled();
    expect(store.model().name).toBe('gemma');
    await store.chooseModel('openrouter/anthropic/claude-5');
    expect(api.patch).toHaveBeenCalledWith({
      defaultModel: { provider: 'openrouter', modelId: 'anthropic/claude-5' },
    });
    expect(store.model().name).toBe('anthropic/claude-5');
  });

  it('does not open a project on picker cancel and lets the user retry a failed picker', async () => {
    const previous = window.piKit;
    const picker = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Picker unavailable'))
      .mockResolvedValueOnce('/project');
    window.piKit = { getBackendUrl: async () => '', showOpenDialog: picker };
    try {
      const store = make();
      const ui = TestBed.inject(UiStore);
      ui.openOnboarding();
      await given(store, [model('p', 'm')], { defaultProvider: 'p', defaultModel: 'm' });
      await store.continueToFolder();
      await store.chooseFolder();
      expect(store.card()).toBe('folder');
      expect(store.folder().phase).toBe('idle');
      await store.chooseFolder();
      expect(store.folder().error).toBe('Picker unavailable');
      expect(threads.create).not.toHaveBeenCalled();
      expect(ui.onboarding()).toBe(true);
      await store.chooseFolder();
      expect(threads.openWorkspace).toHaveBeenCalledExactlyOnceWith('/project');
      expect(threads.create).toHaveBeenCalledExactlyOnceWith('/project');
      expect(threads.select).toHaveBeenCalledWith('t-1');
      // The real chat is what is left: the flow closed itself and is on record as completed.
      expect(ui.onboarding()).toBe(false);
      expect(api.setState).toHaveBeenCalledExactlyOnceWith('completed');
    } finally {
      window.piKit = previous;
    }
  });

  it('opens the scratch folder once as a project, selects its first thread and ends the flow', async () => {
    const store = make();
    const ui = TestBed.inject(UiStore);
    ui.openOnboarding();
    await given(store, [model('p', 'm')], { defaultProvider: 'p', defaultModel: 'm' });
    await store.continueToFolder();
    await Promise.all([store.openFolder(true), store.openFolder(true)]);
    expect(api.scratch).toHaveBeenCalledOnce();
    expect(threads.openWorkspace).toHaveBeenCalledExactlyOnceWith('/data/scratch/try-1');
    expect(threads.create).toHaveBeenCalledExactlyOnceWith('/data/scratch/try-1');
    expect(threads.select).toHaveBeenCalledExactlyOnceWith('t-1');
    expect(store.folderPath()).toBe('/data/scratch/try-1');
    expect(ui.onboarding()).toBe(false);
    expect(api.setState).toHaveBeenCalledExactlyOnceWith('completed');
  });

  it('writes the suggested default when a machine with models but no default opens a folder, and never replaces one pi has', async () => {
    const store = make();
    await given(store, [model('llama-swap', 'gemma')]);
    store.setFolderPath('/p');
    await store.openFolder();
    expect(api.patch).toHaveBeenCalledExactlyOnceWith({ defaultModel: { provider: 'llama-swap', modelId: 'gemma' } });
    expect(threads.create).toHaveBeenCalledWith('/p');
    api.patch.mockClear();
    await given(store, [model('llama-swap', 'gemma'), model('p', 'other')], {
      defaultProvider: 'p',
      defaultModel: 'other',
    });
    store.setFolderPath('/q');
    await store.openFolder();
    expect(api.patch).not.toHaveBeenCalled();
    expect(threads.create).toHaveBeenLastCalledWith('/q');
  });

  it('reports a folder that cannot be opened and stays on the screen', async () => {
    threads.openWorkspace.mockRejectedValueOnce(new Error('There is no folder /nope'));
    const store = make();
    const ui = TestBed.inject(UiStore);
    ui.openOnboarding();
    await given(store, [model('p', 'm')], { defaultProvider: 'p', defaultModel: 'm' });
    await store.continueToFolder();
    store.setFolderPath('/nope');
    await store.openFolder();
    expect(store.folder()).toEqual({ phase: 'idle', error: 'There is no folder /nope' });
    expect(store.card()).toBe('folder');
    expect(ui.onboarding()).toBe(true);
    expect(threads.create).not.toHaveBeenCalled();
    expect(api.setState).not.toHaveBeenCalled();
  });

  it('lets the user try again when opening the chat fails', async () => {
    const store = make();
    const ui = TestBed.inject(UiStore);
    ui.openOnboarding();
    await given(store, [model('p', 'm')], { defaultProvider: 'p', defaultModel: 'm' });
    await store.continueToFolder();
    threads.create.mockRejectedValueOnce(new Error('Cannot create thread'));
    store.setFolderPath('/project');
    await store.openFolder();
    expect(store.card()).toBe('folder');
    expect(store.folder().error).toContain('Cannot create thread');
    expect(ui.onboarding()).toBe(true);
    await store.openFolder();
    expect(store.folder().error).toBeUndefined();
    expect(ui.onboarding()).toBe(false);
    expect(api.setState).toHaveBeenLastCalledWith('completed');
  });

  it('lists every provider pi can sign in to, in pi’s order, with no provider preselected', async () => {
    providers = [
      provider({ id: 'radius', name: 'Radius', methods: ['oauth', 'api_key'] }),
      provider({ id: 'openai', name: 'OpenAI', methods: ['oauth'], subscription: true }),
      provider({ id: 'openrouter', name: 'OpenRouter', methods: ['api_key'] }),
    ];
    const store = make();
    await store.detect();
    expect(store.accounts().map((p) => p.id)).toEqual(['radius', 'openai']);
    expect(store.account()).toBe('');
    store.setAccount('openai');
    await store.detect();
    expect(store.account()).toBe('openai');
  });

  it('forwards the provider cards to Settings’ own sign-in and key workflow', async () => {
    const store = make();
    await store.signInAccount();
    expect(settings.login).not.toHaveBeenCalled();
    store.setAccount('openai');
    await store.signInAccount();
    expect(settings.login).toHaveBeenCalledExactlyOnceWith('openai', 'oauth');
    store.addKey();
    expect(settings.openKeyWorkflow).toHaveBeenCalledOnce();
  });
});
