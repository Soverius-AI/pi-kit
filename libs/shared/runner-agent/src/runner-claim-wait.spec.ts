import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostJobExecution } from './lib/host-job-execution';
import { RunnerJobLoop } from './lib/runner-job-loop';
import { RunnerRelay } from './lib/runner-relay';
import { FakeRelay, HostProcess, RelayCertificate, RunnerJob, type RelayReply } from './runner-fixture.testing';

class ClaimRounds {
  static readonly unreadable: RelayReply = { status: 200, body: { ...RunnerJob.claim(), heartbeatMs: 0 } };
  static readonly readable: RelayReply = { status: 200, body: RunnerJob.claim() };
  static readonly empty: RelayReply = { status: 204 };
  static readonly unavailable: RelayReply = { status: 500 };

  readonly waits: number[] = [];
  private readonly loop: RunnerJobLoop;

  constructor(
    relay: FakeRelay,
    private readonly host: HostProcess,
    private readonly rounds: number,
  ) {
    const execution = { run: async () => RunnerJob.result } as unknown as HostJobExecution;
    this.loop = new RunnerJobLoop(new RunnerRelay(relay.origin, RunnerJob.credential), execution, false, async (ms) => {
      this.waits.push(ms);
      if (this.waits.length === this.rounds) this.host.deliver('SIGINT');
    });
  }

  async run(): Promise<number[]> {
    await this.loop.run();
    return this.waits;
  }
}

describe('the wait between claims', () => {
  const interval = RunnerJobLoop.claimIntervalMs;
  const released = `Cloud assigned job ${RunnerJob.id}, but this runner could not read its work. It gave the job back to Cloud.`;
  let certificate: RelayCertificate;
  let relay: FakeRelay;
  let host: HostProcess;
  let logged: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    certificate = await RelayCertificate.issue();
    certificate.trust();
  });

  afterAll(() => certificate.forget());

  beforeEach(async () => {
    relay = await FakeRelay.start(certificate);
    host = new HostProcess();
    logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    host.restore();
    vi.restoreAllMocks();
    await relay.close();
  });

  it('polls every three seconds and never waits longer than five minutes', () => {
    expect(interval).toBe(3000);
    expect(RunnerJobLoop.claimWaitMs(0)).toBe(interval);
    expect(RunnerJobLoop.claimWaitMs(1)).toBe(interval);
    expect(RunnerJobLoop.claimWaitMs(7)).toBe(192_000);
    expect(RunnerJobLoop.claimWaitMs(8)).toBe(300_000);
    expect(RunnerJobLoop.claimWaitMs(5000)).toBe(300_000);
  });

  it('waits once, twice and four times the poll interval after three unreadable claims in a row', async () => {
    relay.script('/claim', ClaimRounds.unreadable);
    await expect(new ClaimRounds(relay, host, 3).run()).resolves.toEqual([interval, interval * 2, interval * 4]);
    expect(relay.to('/release')).toHaveLength(3);
    expect(logged.mock.calls).toEqual([
      [`${released} It will ask again in 3 seconds.`],
      [`${released} It will ask again in 6 seconds.`],
      [`${released} It will ask again in 12 seconds.`],
    ]);
  });

  it('stops doubling at five minutes however many unreadable claims follow', async () => {
    relay.script('/claim', ClaimRounds.unreadable);
    const waits = await new ClaimRounds(relay, host, 10).run();
    expect(waits.slice(6)).toEqual([192_000, 300_000, 300_000, 300_000]);
    expect(logged.mock.calls.at(-1)).toEqual([`${released} It will ask again in 300 seconds.`]);
  });

  it('goes back to the poll interval after a claim it can read', async () => {
    const { unreadable, readable } = ClaimRounds;
    relay.script('/claim', unreadable, unreadable, readable, unreadable, unreadable);
    await expect(new ClaimRounds(relay, host, 5).run()).resolves.toEqual([
      interval,
      interval * 2,
      interval,
      interval,
      interval * 2,
    ]);
    expect(relay.to(`/jobs/${RunnerJob.id}/complete`)).toHaveLength(1);
  });

  it('goes back to the poll interval after an empty queue', async () => {
    const { unreadable, empty } = ClaimRounds;
    relay.script('/claim', unreadable, unreadable, empty, unreadable);
    await expect(new ClaimRounds(relay, host, 4).run()).resolves.toEqual([interval, interval * 2, interval, interval]);
  });

  it('keeps the longer wait while Cloud is unavailable between unreadable claims', async () => {
    const { unreadable, unavailable } = ClaimRounds;
    relay.script('/claim', unreadable, unreadable, unavailable, unreadable);
    await expect(new ClaimRounds(relay, host, 4).run()).resolves.toEqual([
      interval,
      interval * 2,
      interval * 2,
      interval * 4,
    ]);
  });
});
