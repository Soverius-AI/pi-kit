import { TestBed } from '@angular/core/testing';
import { RunnersPolicy, RunnersRefreshStore } from './runners-refresh';

describe('RunnersRefreshStore', () => {
  const store = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [RunnersRefreshStore] });
    return TestBed.inject(RunnersRefreshStore);
  };

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('beats while it is followed and rests otherwise', () => {
    const refresh = store();
    vi.advanceTimersByTime(RunnersPolicy.refreshMs * 2);
    expect(refresh.beat()).toBe(0);
    refresh.follow(true);
    vi.advanceTimersByTime(RunnersPolicy.refreshMs * 3);
    expect(refresh.beat()).toBe(3);
    refresh.follow(false);
    vi.advanceTimersByTime(RunnersPolicy.refreshMs * 3);
    expect(refresh.beat()).toBe(3);
  });

  it('keeps one rhythm when it is followed twice and stops with its owner', () => {
    const refresh = store();
    refresh.follow(true);
    refresh.follow(true);
    vi.advanceTimersByTime(RunnersPolicy.refreshMs);
    expect(refresh.beat()).toBe(1);
    TestBed.resetTestingModule();
    vi.advanceTimersByTime(RunnersPolicy.refreshMs * 2);
    expect(refresh.beat()).toBe(1);
  });
});
