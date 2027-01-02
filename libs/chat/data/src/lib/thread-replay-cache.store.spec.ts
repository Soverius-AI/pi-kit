import { retainReplays } from '@pi-kit/agent-client';
import { TestBed } from '@angular/core/testing';
import { THREAD_CACHE_IDLE_MS, ThreadReplayCacheStore } from './thread-replay-cache.store';

describe('ThreadReplayCacheStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.resetTestingModule();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });
  const entry = () => ({
    cursor: 'generation:1',
    messages: [{ id: 'u1', role: 'user' as const, content: 'hello' }],
    state: {},
    interrupts: [],
  });

  it('evicts the oldest owner first and separates identical IDs across hosts', () => {
    const entries = { 'host-a:t': { ...entry(), visitedAt: 1 }, 'host-b:t': { ...entry(), visitedAt: 5 } };
    expect(Object.keys(retainReplays(entries, undefined, 10, false, 1))).toEqual(['host-b:t']);
    expect(Object.keys(retainReplays(entries, 'host-a:t', 10, true))).toEqual(['host-a:t']);
  });

  it.each(['idle timeout', 'memory pressure'])('protects the active thread on %s and ignores late events', (reason) => {
    const cache = TestBed.inject(ThreadReplayCacheStore);
    for (const id of ['old', 'active']) {
      cache.activate(id);
      cache.record(id, entry());
    }
    if (reason === 'idle timeout') vi.advanceTimersByTime(THREAD_CACHE_IDLE_MS);
    else window.dispatchEvent(new Event('memorypressure'));
    cache.record('old', entry());
    expect(Object.keys(cache.entries())).toEqual(['active']);
    cache.activate('old');
    expect(cache.entries()['old']).toBeUndefined();
  });

  it('checks Chromium heap pressure without evicting the selected thread', () => {
    const previous = Object.getOwnPropertyDescriptor(performance, 'memory');
    try {
      Object.defineProperty(performance, 'memory', {
        configurable: true,
        value: { usedJSHeapSize: 90, jsHeapSizeLimit: 100 },
      });
      const cache = TestBed.inject(ThreadReplayCacheStore);
      cache.activate('old');
      cache.record('old', entry());
      cache.activate('active');
      cache.record('active', entry());
      vi.advanceTimersByTime(30_000);
      expect(Object.keys(cache.entries())).toEqual(['active']);
    } finally {
      if (previous) Object.defineProperty(performance, 'memory', previous);
      else Reflect.deleteProperty(performance, 'memory');
    }
  });
});
