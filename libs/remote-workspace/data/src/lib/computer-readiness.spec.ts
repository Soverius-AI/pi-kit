import { TestBed } from '@angular/core/testing';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { ComputerReadinessStore, ReadinessPolicy } from './computer-readiness';

describe('ComputerReadinessStore', () => {
  const host = '33333333-3333-4333-8333-333333333333';
  const overview = { kind: 'overview', providers: [], skills: [], defaultModel: null };
  let replies: (unknown | number)[] = [];
  let asked = 0;
  const store = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
    return TestBed.inject(ComputerReadinessStore);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    asked = 0;
    vi.stubGlobal('fetch', () => {
      asked++;
      const reply = replies.shift() ?? overview;
      return Promise.resolve(
        typeof reply === 'number' ? Response.json({ message: 'Refused.' }, { status: reply }) : Response.json(reply),
      );
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reads once per computer and records whether it has a default model', async () => {
    replies = [overview];
    const readiness = store();
    await readiness.check(host);
    await readiness.check(host);
    expect(asked).toBe(1);
    expect(readiness.models()).toEqual({ [host]: false });
  });

  it('does not ask a failing computer again until its retry time, unless the caller insists', async () => {
    replies = [502, 502, { ...overview, defaultModel: { provider: 'openai', modelId: 'gpt' } }];
    const readiness = store();
    await readiness.check(host);
    await readiness.check(host);
    await vi.advanceTimersByTimeAsync(ReadinessPolicy.retryMs - 1);
    await readiness.check(host);
    expect(asked).toBe(1);
    expect(readiness.models()).toEqual({});

    await readiness.check(host, true);
    expect(asked).toBe(2);

    await vi.advanceTimersByTimeAsync(ReadinessPolicy.retryMs);
    await readiness.check(host);
    expect(asked).toBe(3);
    expect(readiness.models()).toEqual({ [host]: true });
  });

  it('gives a second caller the read that is already under way', async () => {
    replies = [overview];
    const readiness = store();
    const first = readiness.check(host, true);
    const second = readiness.check(host, true);
    expect(second).toBe(first);
    await first;
    expect(asked).toBe(1);
  });
});
