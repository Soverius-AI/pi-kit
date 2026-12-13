import { TestBed } from '@angular/core/testing';
import { acpProvidersList, provideMockApi } from '@pi-kit/api';
import { ThreadEngines } from './thread-engines';
import { AcpProvidersStore } from './acp-providers.store';

describe('AcpProvidersStore', () => {
  const list = vi.fn(async () => [
    { id: 'codex', installed: true },
    { id: 'claude-code', installed: false },
  ]);
  async function load() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: provideMockApi([[acpProvidersList, list, () => []]]) });
    const store = TestBed.inject(AcpProvidersStore);
    await vi.advanceTimersByTimeAsync(0);
    return store;
  }
  beforeEach(() => {
    vi.useFakeTimers();
    list.mockClear();
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });
  it('persists the selected engine, falling back to pi-kit when an adapter is unavailable', async () => {
    vi.stubGlobal('piKit', {});
    await load();
    const engines = TestBed.inject(ThreadEngines);
    expect(engines.defaultEngine().key).toBe('pi');
    expect(engines.choices().map((o) => o.key)).toEqual(['pi', 'acp:codex']);
    engines.setDefault('acp:codex');
    const adapters = await load();
    const restored = TestBed.inject(ThreadEngines);
    expect(restored.defaultEngine().harness).toEqual({ kind: 'acp', agentId: 'codex' });
    adapters.show('codex', false);
    expect(restored.defaultEngine().key).toBe('pi');
    adapters.show('codex', true);
    expect(restored.defaultEngine().key).toBe('acp:codex');
  });

  it.each(['freehand', 'freehand-extended', 'acp:freehand'])(
    'uses the installed Microsoft ACP agent for the saved %s preference',
    async (key) => {
      vi.stubGlobal('piKit', {});
      localStorage.setItem('pi-kit.default-engine.v1', key);
      list.mockResolvedValueOnce([{ id: 'freehand', installed: true }]);
      const adapters = await load();
      const engines = TestBed.inject(ThreadEngines);
      expect(await engines.forCreation()).toEqual({ kind: 'acp', agentId: 'freehand' });
      adapters.show('freehand', false);
      expect(engines.defaultEngine().key).toBe('pi');
    },
  );

  it('waits for startup detection when creating a thread with an ACP default', async () => {
    vi.stubGlobal('piKit', {});
    await load();
    TestBed.inject(ThreadEngines).setDefault('acp:codex');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: provideMockApi([[acpProvidersList, list, () => []]]) });
    const engines = TestBed.inject(ThreadEngines);
    const selection = engines.forCreation();
    await vi.advanceTimersByTimeAsync(0);
    expect(await selection).toEqual({ kind: 'acp', agentId: 'codex' });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('offers Mistral Vibe after detection and keeps its default separate from pi-kit models', async () => {
    vi.stubGlobal('piKit', {});
    const adapters = await load();
    const engines = TestBed.inject(ThreadEngines);
    expect(engines.choices().some((item) => item.key === 'acp:mistral-vibe')).toBe(false);
    list.mockResolvedValueOnce([{ id: 'mistral-vibe', installed: true }]);
    await adapters.refresh();
    const harness = { kind: 'acp', agentId: 'mistral-vibe' };
    expect(engines.choices()).toContainEqual({ key: 'acp:mistral-vibe', name: 'Mistral Vibe', harness });
    expect(engines.defaultEngine().key).toBe('pi');
    engines.setDefault('acp:mistral-vibe');
    expect(await engines.forCreation()).toEqual(harness);
    adapters.show('mistral-vibe', false);
    expect(await engines.forCreation()).toEqual({ kind: 'pi' });
  });

  it('offers only installed agents and remembers which ones to show', async () => {
    vi.stubGlobal('piKit', {});
    const store = await load();
    expect(store.choices().map((p) => p.name)).toEqual(['Codex']);
    store.show('codex', false);
    const restored = await load();
    expect(restored.choices()).toEqual([]);
    restored.show('codex', true);
    expect(restored.choices().map((p) => p.name)).toEqual(['Codex']);
    list.mockRejectedValueOnce(new Error('offline'));
    await restored.refresh();
    expect(restored.failed()).toBe(true);
    expect(restored.choices()).toEqual([]);
  });
  it.each(['owner', 'device'])('falls back to pi in the relayed %s browser', async (connection) => {
    vi.stubGlobal('piKit', undefined);
    localStorage.setItem('pi-kit.default-engine.v1', 'freehand');
    const meta = document.createElement('meta');
    meta.name = 'pi-kit-connection';
    meta.content = connection;
    document.head.append(meta);
    try {
      await load();
      const engines = TestBed.inject(ThreadEngines);
      expect(engines.local).toBe(false);
      expect(engines.choices().map((o) => o.key)).toEqual(['pi']);
      expect(engines.defaultEngine().key).toBe('pi');
      expect(await engines.forCreation()).toEqual({ kind: 'pi' });
      engines.setDefault('freehand');
      expect(localStorage.getItem('pi-kit.default-engine.v1')).toBe('freehand');
      expect(engines.defaultEngine().key).toBe('pi');
    } finally {
      meta.remove();
    }
  });

  it('does not probe the host from the browser client', async () => {
    vi.stubGlobal('piKit', undefined);
    expect((await load()).choices()).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });
});
