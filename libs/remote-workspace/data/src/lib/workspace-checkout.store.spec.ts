import { TestBed } from '@angular/core/testing';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { WorkspaceCloneRequest } from '@pi-kit/remote-protocol';
import { CheckoutPolicy, WorkspaceCheckoutStore } from './workspace-checkout.store';

describe('WorkspaceCheckoutStore', () => {
  const request: WorkspaceCloneRequest = {
    project: 'demo',
    repository: 'https://example.com/acme/demo.git',
    operationId: '44444444-4444-4444-8444-444444444444',
  };
  const calls: string[] = [];
  let replies: (unknown | number)[] = [];
  const store = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [WorkspaceCheckoutStore] });
    return TestBed.inject(WorkspaceCheckoutStore);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
    vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
      calls.push((options.method ?? 'GET') + ' ' + url.slice(url.indexOf('/checkout')));
      const reply = replies.shift();
      return Promise.resolve(
        typeof reply === 'number' ? Response.json({ message: 'Refused.' }, { status: reply }) : Response.json(reply),
      );
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('follows a clone until the computer reports it ready', async () => {
    replies = [{ state: 'cloning' }, { state: 'cloning' }, { state: 'ready' }];
    const checkout = store();
    const done = checkout.clone('host-1', request);
    await vi.advanceTimersByTimeAsync(0);
    expect(checkout.progress()).toEqual({ state: 'cloning' });
    expect(checkout.starting()).toBe(false);
    await vi.advanceTimersByTimeAsync(CheckoutPolicy.pollMs * 2);
    await expect(done).resolves.toBe('demo');
    expect(checkout.progress()).toEqual({ state: 'ready' });
    expect(calls).toEqual([
      'POST /checkout',
      'GET /checkout/' + request.operationId + '?project=demo',
      'GET /checkout/' + request.operationId + '?project=demo',
    ]);
  });

  it('rejects with the reason of a failed clone and keeps its state', async () => {
    replies = [{ state: 'failed', message: 'Repository not found.' }];
    const checkout = store();
    await expect(checkout.clone('host-1', request)).rejects.toMatchObject({
      detail: { text: 'Repository not found.' },
    });
    expect(checkout.progress()).toEqual({ state: 'failed', message: 'Repository not found.' });
  });

  it('asks for the progress when the start was not answered and goes on from there', async () => {
    replies = [502, { state: 'ready' }];
    await expect(store().clone('host-1', request)).resolves.toBe('demo');
  });

  it('rejects with a CloudProblem when neither the start nor its progress is known', async () => {
    replies = [502, { state: 'unknown' }];
    const checkout = store();
    const failed = checkout.clone('host-1', request);
    await expect(failed).rejects.toBeInstanceOf(CloudProblem);
    expect(checkout.progress()).toBeNull();
    expect(checkout.starting()).toBe(false);
  });

  it('stops asking and reports the status unavailable after the follow time', async () => {
    replies = Array.from({ length: 200 }, () => ({ state: 'cloning' }));
    const checkout = store();
    const outcome = checkout.clone('host-1', request).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(CheckoutPolicy.followMs + CheckoutPolicy.pollMs);
    expect(await outcome).toMatchObject({ detail: { key: 'cloud.workspace.checkout.statusUnavailable' } });
    expect(checkout.progress()).toBeNull();
  });

  it('starts one clone at a time and stops when it is cancelled', async () => {
    replies = [{ state: 'cloning' }, { state: 'cloning' }];
    const checkout = store();
    const first = checkout.clone('host-1', request);
    await vi.advanceTimersByTimeAsync(0);
    await expect(checkout.clone('host-1', request)).resolves.toBeUndefined();
    checkout.cancel();
    await vi.advanceTimersByTimeAsync(CheckoutPolicy.pollMs);
    await expect(first).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
  });
});
