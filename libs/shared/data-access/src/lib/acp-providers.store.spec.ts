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
    const store = await load();
    const engines = TestBed.inject(ThreadEngines);
    expect(engines.choices().map((o) => o.key)).toEqual(['pi']);
    store.addBuiltIn('codex');
    expect(engines.defaultEngine().key).toBe('pi');
    expect(engines.choices().map((o) => o.key)).toEqual(['pi', 'acp:codex']);
    engines.setDefault('acp:codex');
    const adapters = await load();
    const restored = TestBed.inject(ThreadEngines);
    expect(restored.defaultEngine().harness).toEqual({ kind: 'acp', agentId: 'codex' });
    await adapters.remove('codex');
    expect(restored.defaultEngine().key).toBe('pi');
    expect((await load()).choices()).toEqual([]);
    const fresh = TestBed.inject(AcpProvidersStore);
    fresh.addBuiltIn('codex');
    expect(TestBed.inject(ThreadEngines).defaultEngine().key).toBe('acp:codex');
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
      expect(localStorage.getItem('pi-kit.acp-added.v1')).toBe('freehand');
      await adapters.remove('freehand');
      expect(engines.defaultEngine().key).toBe('pi');
    },
  );

  it('waits for startup detection when creating a thread with an ACP default', async () => {
    vi.stubGlobal('piKit', {});
    (await load()).addBuiltIn('codex');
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
    adapters.addBuiltIn('mistral-vibe');
    expect(engines.choices().map((o) => o.key)).toEqual(['pi']);
    list.mockResolvedValueOnce([{ id: 'mistral-vibe', installed: true }]);
    await adapters.refresh();
    const harness = { kind: 'acp', agentId: 'mistral-vibe' };
    expect(engines.choices()).toContainEqual({ key: 'acp:mistral-vibe', name: 'Mistral Vibe', harness });
    expect(engines.defaultEngine().key).toBe('pi');
    engines.setDefault('acp:mistral-vibe');
    expect(await engines.forCreation()).toEqual(harness);
    await adapters.remove('mistral-vibe');
    expect(await engines.forCreation()).toEqual({ kind: 'pi' });
  });

  it('offers confirmed custom agents in the thread menu and restores their default after detection', async () => {
    const config = { name: 'Local example', executable: 'example', args: ['--acp', 'a b'] };
    const agent = { ...config, id: 'custom-123' };
    const addAcpAgent = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const customAcpAgents = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([agent]);
    vi.stubGlobal('piKit', { addAcpAgent, customAcpAgents, removeAcpAgent: async () => true });
    list.mockResolvedValue([{ id: agent.id, installed: true }]);
    try {
      const store = await load();
      expect(await store.add(config)).toBe(false);
      expect(store.choices()).toEqual([]);
      expect(await store.add(config)).toBe(true);
      const engines = TestBed.inject(ThreadEngines);
      engines.setDefault('acp:' + agent.id);
      expect(engines.defaultEngine().name).toBe(agent.name);
      const again = await load();
      const restored = TestBed.inject(ThreadEngines);
      expect(await restored.forCreation()).toEqual({ kind: 'acp', agentId: agent.id });
      customAcpAgents.mockResolvedValueOnce([]);
      await again.remove(agent.id);
      expect(restored.defaultEngine().key).toBe('pi');
    } finally {
      list.mockReset();
    }
  });

  it('offers only installed agents and remembers which ones to show', async () => {
    vi.stubGlobal('piKit', {});
    const store = await load();
    expect(store.choices()).toEqual([]);
    store.addBuiltIn('codex');
    expect(store.choices().map((p) => p.name)).toEqual(['Codex']);
    await store.remove('codex');
    const restored = await load();
    expect(restored.choices()).toEqual([]);
    restored.addBuiltIn('codex');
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
