import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BackendWatchdog,
  type BackendHandle,
  DEFAULT_WATCHDOG_OPTIONS,
  type WatchdogHost,
  type WatchdogOptions,
  type WatchdogStatus,
} from './watchdog';

class FakeHost implements WatchdogHost {
  statuses: WatchdogStatus[] = [];
  launches = 0;
  /** Set to make the next launches fail with this message. */
  failLaunch: string | undefined;
  pingAnswer = true;
  pings = 0;
  current?: { die(code?: number | null, signal?: string): void; killed: boolean };

  async exit(code: number | null = 1, signal?: string) {
    if (!this.current) throw new Error('No backend launched');
    this.current.die(code, signal);
    await settle();
  }

  launch(): Promise<BackendHandle> {
    this.launches += 1;
    if (this.failLaunch) return Promise.reject(new Error(this.failLaunch));
    let resolve!: (value: Awaited<BackendHandle['exited']>) => void;
    const exited = new Promise<Awaited<BackendHandle['exited']>>((done) => {
      resolve = done;
    });
    const entry = {
      killed: false,
      die: (code: number | null = 1, signal?: string) => resolve({ code, signal }),
    };
    this.current = entry;
    return Promise.resolve({
      exited,
      kill: () => {
        entry.killed = true;
        entry.die(null, 'SIGTERM');
      },
    });
  }

  async ping(): Promise<boolean> {
    this.pings += 1;
    return this.pingAnswer;
  }

  schedule(fn: () => void, ms: number): () => void {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  }

  now() {
    return Date.now();
  }

  report(status: WatchdogStatus): void {
    this.statuses.push(status);
  }

  advance(ms: number) {
    return vi.advanceTimersByTimeAsync(ms);
  }

  get states(): string[] {
    return this.statuses.map((s) => s.state);
  }
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const options = (patch: Partial<WatchdogOptions> = {}): WatchdogOptions => ({
  ...DEFAULT_WATCHDOG_OPTIONS,
  enabled: true,
  pingIntervalMs: 0,
  ...patch,
});

async function started(host: FakeHost, patch: Partial<WatchdogOptions> = {}): Promise<BackendWatchdog> {
  const dog = new BackendWatchdog(host, options(patch));
  dog.start();
  await settle();
  return dog;
}

describe('BackendWatchdog', () => {
  let host: FakeHost;
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    host = new FakeHost();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('defaults to no health polling and no automatic crash recovery', async () => {
    const dog = new BackendWatchdog(host);
    dog.start();
    await settle();
    await host.advance(60_000);
    expect(host.pings).toBe(0);
    expect(host.launches).toBe(1);
    await host.exit();
    expect(dog.status.state).toBe('failed');
    await host.advance(60_000);
    expect(host.launches).toBe(1);
  });

  it('enables polling live and disables it without killing the running backend', async () => {
    const dog = await started(host, { enabled: false, pingIntervalMs: 1000 });
    dog.setEnabled(true);
    await host.advance(1000);
    expect(host.pings).toBe(1);
    dog.setEnabled(false);
    await host.advance(60_000);
    expect(host.pings).toBe(1);
    expect(host.current?.killed).toBe(false);
    await host.exit();
    expect(dog.status.state).toBe('failed');
    dog.setEnabled(true);
    await settle();
    expect(host.launches).toBe(2);
    expect(dog.status.state).toBe('running');
  });

  it.each([
    ['disabling recovery', (dog: BackendWatchdog) => dog.setEnabled(false), 'failed'],
    ['stopping', (dog: BackendWatchdog) => dog.stop(), 'stopped'],
  ] as const)('%s cancels a pending restart', async (_, cancel, state) => {
    const dog = await started(host);
    await host.exit();
    cancel(dog);
    await host.advance(60_000);
    expect(host.launches).toBe(1);
    expect(dog.status.state).toBe(state);
  });

  it('ignores an in-flight ping from before the setting was switched off and on', async () => {
    let finish!: (ok: boolean) => void;
    host.ping = () => new Promise((resolve) => (finish = resolve));
    const dog = await started(host, { pingIntervalMs: 1000, pingFailuresToKill: 1 });
    await host.advance(1000);
    dog.setEnabled(false);
    dog.setEnabled(true);
    finish(false);
    await settle();
    expect(host.current?.killed).toBe(false);
  });

  it('permits an explicit update restart once with automatic recovery off', async () => {
    const dog = await started(host, { enabled: false, pingIntervalMs: 1000 });
    dog.restartOnExit();
    await host.exit(0);
    await host.advance(500);
    expect(host.launches).toBe(2);
    expect(dog.status).toEqual({ state: 'running', restarts: 1 });
    expect(host.pings).toBe(0);
    await host.exit();
    await host.advance(60_000);
    expect(host.launches).toBe(2);
    expect(dog.status.state).toBe('failed');
  });

  it('an acknowledged update restart does not exhaust the crash recovery budget', async () => {
    const dog = await started(host, { baseDelayMs: 10, maxFailures: 1 });
    await host.exit();
    await host.advance(10);
    dog.restartOnExit();
    await host.exit(0);
    expect(dog.status.state).toBe('restarting');
    await host.advance(10);
    expect(host.launches).toBe(3);
    expect(dog.status.state).toBe('running');
    await host.exit();
    expect(host.statuses.at(-1)).toMatchObject({ state: 'restarting', attempt: 1, delayMs: 10 });
  });

  it('manual retry still works when automatic recovery is disabled', async () => {
    const dog = await started(host, { enabled: false });
    await host.exit();
    dog.retry();
    await settle();
    expect(host.launches).toBe(2);
    expect(dog.status.state).toBe('running');
  });

  it('when enabled, checks every 30 seconds and logs when three failed checks cause a termination', async () => {
    await started(host, { ...DEFAULT_WATCHDOG_OPTIONS, enabled: true });
    const backend = host.current;
    host.pingAnswer = false;
    await host.advance(29_999);
    expect(host.pings).toBe(0);
    expect(backend?.killed).toBe(false);
    await host.advance(1);
    expect(host.pings).toBe(1);
    await host.advance(30_000);
    expect(host.pings).toBe(2);
    expect(backend?.killed).toBe(false);
    await host.advance(30_000);
    expect(host.pings).toBe(3);
    expect(backend?.killed).toBe(true);
    expect(host.statuses.at(-1)).toMatchObject({
      state: 'restarting',
      reason: 'the watchdog stopped the backend after 3 consecutive failed health checks (signal SIGTERM)',
    });
  });

  it('resets consecutive failures after a successful third health check', async () => {
    const dog = await started(host, { ...DEFAULT_WATCHDOG_OPTIONS, enabled: true });
    host.pingAnswer = false;
    await host.advance(60_000);
    host.pingAnswer = true;
    await host.advance(30_000);
    expect(host.pings).toBe(3);
    host.pingAnswer = false;
    await host.advance(60_000);
    expect(host.pings).toBe(5);
    expect(host.current?.killed).toBe(false);
    expect(dog.status.state).toBe('running');
  });

  it('when enabled, still restarts an actual process exit without waiting for the 30-second health interval', async () => {
    await started(host, { ...DEFAULT_WATCHDOG_OPTIONS, enabled: true });
    await host.exit();
    expect(host.statuses.at(-1)).toMatchObject({
      state: 'restarting',
      delayMs: 500,
      reason: 'the backend exited (code 1)',
    });
    await host.advance(500);
    expect(host.launches).toBe(2);
    expect(host.pings).toBe(0);
  });

  it('restarts a crashed backend after the base delay and counts the restart', async () => {
    const dog = await started(host);
    expect(host.states).toEqual(['starting', 'running']);
    expect(dog.status).toEqual({ state: 'running', restarts: 0 });
    await host.exit(null, 'SIGKILL');
    expect(host.statuses.at(-1)).toMatchObject({
      state: 'restarting',
      attempt: 1,
      delayMs: 500,
      reason: 'the backend exited (signal SIGKILL)',
    });
    await host.advance(499);
    expect(host.launches).toBe(1);
    await host.advance(1);
    expect(host.launches).toBe(2);
    expect(host.statuses.at(-1)).toEqual({ state: 'running', restarts: 1 });
    expect(dog.status.restarts).toBe(1);
  });

  it('caps repeated crash delays and resets them after a stable run', async () => {
    await started(host, { baseDelayMs: 100, maxDelayMs: 350, maxFailures: 5, stableAfterMs: 1000 });
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      await host.exit();
      const status = host.statuses.at(-1);
      delays.push(status?.delayMs ?? -1);
      await host.advance(status?.delayMs ?? 0);
    }
    expect(delays).toEqual([100, 200, 350, 350, 350]);
    expect(host.statuses.filter((s) => s.state === 'restarting').map((s) => s.attempt)).toEqual([1, 2, 3, 4, 5]);
    await host.advance(1000); // stable now
    await host.exit();
    expect(host.statuses.at(-1)).toMatchObject({ state: 'restarting', attempt: 1, delayMs: 100 });
  });

  it('gives up after too many failures in a row, and retry() starts again from a clean slate', async () => {
    const dog = await started(host, { baseDelayMs: 10, maxFailures: 2 });
    for (const delay of [10, 20]) {
      await host.exit();
      await host.advance(delay);
    }
    await host.exit();
    expect(host.statuses.at(-1)).toMatchObject({ state: 'failed', reason: 'the backend exited (code 1)' });
    const launches = host.launches;
    await host.advance(60_000);
    expect(host.launches).toBe(launches); // no further attempt on its own
    dog.retry();
    await settle();
    expect(dog.status.state).toBe('running');
    await host.exit();
    expect(host.statuses.at(-1)).toMatchObject({ state: 'restarting', attempt: 1 });
  });

  it('treats a backend that never becomes healthy like a crash', async () => {
    host.failLaunch = 'did not become healthy within 30s';
    const dog = await started(host, { baseDelayMs: 50, maxFailures: 2 });
    expect(host.statuses.at(-1)).toMatchObject({
      state: 'restarting',
      attempt: 1,
      reason: 'the backend did not start (did not become healthy within 30s)',
    });
    await host.advance(50);
    await host.advance(100);
    expect(host.statuses.at(-1)?.state).toBe('failed');
    expect(host.launches).toBe(3);
    host.failLaunch = undefined;
    dog.retry();
    await settle();
    expect(dog.status).toEqual({ state: 'running', restarts: 1 });
  });

  it('stop() kills the backend and nothing restarts afterwards', async () => {
    const dog = await started(host);
    const backend = host.current;
    dog.stop();
    await settle();
    expect(backend?.killed).toBe(true);
    expect(dog.status.state).toBe('stopped');
    await host.advance(60_000);
    expect(host.launches).toBe(1);
  });

  it('kills a backend that is alive but stops answering, then restarts it', async () => {
    await started(host, { pingIntervalMs: 1000, pingFailuresToKill: 3, baseDelayMs: 10 });
    const first = host.current;
    host.pingAnswer = false;
    await host.advance(2999);
    expect(first?.killed).toBe(false);
    await host.advance(1);
    expect(first?.killed).toBe(true);
    await host.advance(10);
    expect(host.launches).toBe(2);
    expect(host.statuses.at(-1)?.state).toBe('running');
  });

  it('regression: a backend that hangs after every start ends in failed instead of restarting forever', async () => {
    await started(host, { ...DEFAULT_WATCHDOG_OPTIONS, enabled: true, baseDelayMs: 10, maxFailures: 2 });
    host.pingAnswer = false;
    for (let i = 0; i < 3; i++) await host.advance(DEFAULT_WATCHDOG_OPTIONS.pingIntervalMs * 3 + 100);
    expect(host.statuses.filter((s) => s.state === 'restarting').map((s) => s.attempt)).toEqual([1, 2]);
    expect(host.statuses.at(-1)?.state).toBe('failed');
  });

  it('a watchdog kill after a long healthy stretch still starts from a clean slate', async () => {
    await started(host, { pingIntervalMs: 1000, pingFailuresToKill: 3, stableAfterMs: 5000, baseDelayMs: 10 });
    host.current?.die(1);
    await host.advance(10);
    await host.advance(6000);
    host.pingAnswer = false;
    await host.advance(3000);
    expect(host.statuses.filter((s) => s.state === 'restarting').map((s) => s.attempt)).toEqual([1, 1]);
  });
});
