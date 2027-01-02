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

  it('backs off after unreadable claims from three seconds to a five minute cap', async () => {
    relay.script('/claim', ClaimRounds.unreadable);
    const waits = await new ClaimRounds(relay, host, 10).run();
    expect(waits).toEqual([3000, 6000, 12000, 24000, 48000, 96000, 192000, 300000, 300000, 300000]);
    expect(RunnerJobLoop.claimWaitMs(5000)).toBe(300_000);
    expect(relay.to('/release')).toHaveLength(10);
    expect(logged.mock.calls).toEqual(waits.map((ms) => [`${released} It will ask again in ${ms / 1000} seconds.`]));
  });

  it.each([
    ['readable claim', ClaimRounds.readable, [1, 2, 1, 1, 2], 1],
    ['empty queue', ClaimRounds.empty, [1, 2, 1, 1, 2], 0],
    ['unavailable relay', ClaimRounds.unavailable, [1, 2, 2, 4, 8], 0],
  ] as const)('handles a %s between unreadable claims', async (_, middle, multipliers, completed) => {
    const { unreadable } = ClaimRounds;
    relay.script('/claim', unreadable, unreadable, middle, unreadable, unreadable);
    const waits = await new ClaimRounds(relay, host, 5).run();
    expect(waits).toEqual(multipliers.map((n) => n * 3000));
    expect(relay.to(`/jobs/${RunnerJob.id}/complete`)).toHaveLength(completed);
  });
});
