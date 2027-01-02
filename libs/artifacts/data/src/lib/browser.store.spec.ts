import { deferred } from '@pi-kit/testing';
import { inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ApiClient,
  EntryApiClient,
  WORKBENCH,
  browserAction,
  browserState,
  peerBrowserAction,
  peerBrowserState,
  provideMockApi,
} from '@pi-kit/api';
import { emptyBrowserState, type BrowserState, type BrowserResult, type BrowserAction } from '@pi-kit/protocol';
import { BrowserStore } from './browser.store';

describe('BrowserStore ownership', () => {
  function watch(
    read: (id: string) => Promise<BrowserState>,
    write: (action: BrowserAction) => Promise<BrowserResult>,
  ) {
    TestBed.configureTestingModule({
      providers: [
        BrowserStore,
        ...provideMockApi([
          [browserState, read, (o) => [o.path?.['id']]],
          [browserAction, write, (o) => [o.body]],
        ]),
      ],
    });
    const store = TestBed.inject(BrowserStore);
    store.watch('a', 750);
    return store;
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('rejects an old chat read and a late mutation after selecting another chat', async () => {
    vi.useFakeTimers();
    const oldRead = deferred<BrowserState>();
    const oldWrite = deferred<BrowserResult>();
    const read = vi.fn((id: string) => (id === 'a' ? oldRead.promise : Promise.resolve(emptyBrowserState(id, true))));
    const write = vi.fn(() => oldWrite.promise);
    const store = watch(read, write);
    const action = store.act({ action: 'navigate', url: 'http://localhost:3000' });
    store.watch('b', 750);
    await vi.advanceTimersByTimeAsync(0);
    oldRead.resolve({ ...emptyBrowserState('a', true), url: 'http://old' });
    oldWrite.resolve({ state: { ...emptyBrowserState('a', true), url: 'http://old' } });
    expect(await action).toBeUndefined();
    expect(store.page()?.threadId).toBe('b');
    expect(store.page()?.url).toBe('');
    expect(store.busy()).toBe(false);
  });

  it('does not let a poll begun before navigation overwrite the confirmed page', async () => {
    vi.useFakeTimers();
    const stale = deferred<BrowserState>();
    const read = vi.fn(() => stale.promise);
    const write = vi.fn(async () => ({
      state: { ...emptyBrowserState('a', true), open: true, url: 'http://localhost:3000/' },
    }));
    const store = watch(read, write);
    await store.act({ action: 'navigate', url: 'http://localhost:3000' });
    stale.resolve(emptyBrowserState('a', true));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.page()?.url).toBe('http://localhost:3000/');
    expect(store.page()?.open).toBe(true);
    const before = read.mock.calls.length;
    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(2000);
    expect(read).toHaveBeenCalledTimes(before);
  });
  it('shows the picker as active immediately and preserves Stop while its start request is pending', async () => {
    const started = deferred<BrowserResult>();
    const state = { ...emptyBrowserState('a', true), open: true, documentId: 'doc' };
    const write = vi.fn((action) =>
      action.enabled ? started.promise : Promise.resolve({ state: { ...state, inspecting: false } }),
    );
    const store = watch(async () => state, write);
    await vi.waitFor(() => expect(store.page()?.open).toBe(true));
    const start = store.act({ action: 'inspect', enabled: true });
    expect(store.page()?.inspecting).toBe(true);
    expect(store.busy()).toBe(true);
    const stop = store.act({ action: 'inspect', enabled: false });
    expect(write).toHaveBeenCalledTimes(1);
    started.resolve({ state: { ...state, inspecting: true } });
    await Promise.all([start, stop]);
    expect(write.mock.calls.map(([action]) => action.enabled)).toEqual([true, false]);
    expect(store.page()?.inspecting).toBe(false);
    expect(store.busy()).toBe(false);
  });

  it('discards a queued inspection stop when its chat changes', async () => {
    const started = deferred<BrowserResult>();
    const write = vi.fn(() => started.promise);
    const store = watch(async (id) => emptyBrowserState(id, true), write);
    const start = store.act({ action: 'inspect', enabled: true });
    const stop = store.act({ action: 'inspect', enabled: false });
    store.watch('b', 750);
    started.resolve({ state: { ...emptyBrowserState('a', true), inspecting: true } });
    await Promise.all([start, stop]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(store.threadId()).toBe('b');
    expect(store.page()?.inspecting).not.toBe(true);
  });

  it('restores the inspection button if native inspection fails to start', async () => {
    const state = { ...emptyBrowserState('a', true), open: true, inspecting: false };
    const store = watch(
      async () => state,
      async () => {
        throw new Error('Picker unavailable');
      },
    );
    await vi.waitFor(() => expect(store.page()?.open).toBe(true));
    await store.act({ action: 'inspect', enabled: true });
    expect(store.page()?.inspecting).toBe(false);
    expect(store.error()).toContain('Picker unavailable');
    expect(store.busy()).toBe(false);
  });
});

describe("BrowserStore in a paired computer's environment", () => {
  afterEach(() => TestBed.resetTestingModule());

  it('serves the page from this desktop through the entry, addressed by the owner and thread', async () => {
    const peerId = 'f1a77d38-aa39-45b9-ac63-60a662a9737d';
    const proxied = vi.fn(async () => emptyBrowserState('t', true));
    const read = vi.fn(async (_peer: string, id: string) => ({
      ...emptyBrowserState(id, true),
      url: 'http://mini:5173/',
    }));
    const write = vi.fn(async (_peer: string, id: string) => ({
      state: { ...emptyBrowserState(id, true), open: true },
    }));
    TestBed.configureTestingModule({
      providers: [
        BrowserStore,
        ...provideMockApi([
          [browserState, proxied, () => []],
          [browserAction, proxied, () => []],
          [peerBrowserState, read, (o) => [o.path?.['peerId'], o.path?.['id']]],
          [peerBrowserAction, write, (o) => [o.path?.['peerId'], o.path?.['id']]],
        ]),
        { provide: WORKBENCH, useValue: { remote: true, ownerId: peerId } },
        { provide: EntryApiClient, useFactory: () => ({ client: inject(ApiClient).client }) },
      ],
    });
    const store = TestBed.inject(BrowserStore);
    store.watch('remote-thread', 60_000);
    await vi.waitFor(() => expect(store.page()?.url).toBe('http://mini:5173/'));
    await store.act({ action: 'navigate', url: 'http://localhost:5173/' });
    expect(read).toHaveBeenCalledWith(peerId, 'remote-thread');
    expect(write).toHaveBeenCalledWith(peerId, 'remote-thread');
    expect(proxied).not.toHaveBeenCalled();
    store.watch(undefined, 60_000);
  });
});
