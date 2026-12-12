import { TestBed } from '@angular/core/testing';
import { acpProvidersList, provideMockApi } from '@pi-kit/api';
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
  it('does not probe the host from the browser client', async () => {
    vi.stubGlobal('piKit', undefined);
    expect((await load()).choices()).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });
});
