import { describe, expect, it } from 'vitest';
import { WorkbenchUsage } from './workbench-usage';

class Run {
  static readonly id = '0b9d7a52-3c1e-4f6a-8d2b-7e5c4a3f2b1d';
  static readonly started = { type: 'RUN_STARTED', runId: Run.id };
  static readonly finished = { type: 'RUN_FINISHED' };
  static readonly unavailable = {
    version: 1,
    type: 'usage',
    threadId: 'thread-1',
    operationId: Run.id,
    status: 'unavailable',
  };

  readonly usage = new WorkbenchUsage('thread-1', Run.id);

  static turn(messageId: string | undefined, input: number): Record<string, unknown> {
    return {
      type: 'ACTIVITY_SNAPSHOT',
      messageId,
      activityType: 'pi.turn_usage',
      content: { input, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, provider: 'anthropic', model: 'claude-ü' },
    };
  }

  static bytes(...events: unknown[]): Buffer {
    return Buffer.from(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
  }

  static measured(requests: number, input: number): Record<string, unknown> {
    return {
      ...Run.unavailable,
      status: 'measured',
      measurement: {
        lines: [{ provider: 'anthropic', model: 'claude-_', requests, input, output: 0, cacheRead: 0, cacheWrite: 0 }],
      },
    };
  }

  static report(...events: unknown[]) {
    return new Run().read(Run.bytes(...events));
  }

  read(...chunks: Uint8Array[]) {
    for (const chunk of chunks) this.usage.append(chunk);
    return this.usage.report();
  }
}

describe('WorkbenchUsage', () => {
  it('sums the usage events between RUN_STARTED and RUN_FINISHED of its run', () => {
    expect(
      Run.report(
        Run.turn('usage:m0', 1000),
        Run.started,
        Run.turn('usage:m1', 10),
        Run.turn('usage:m2', 5),
        Run.finished,
      ),
    ).toEqual(Run.measured(2, 15));
  });

  it('reads events split across chunks, in the middle of a line or of a character', () => {
    const bytes = Run.bytes(Run.started, Run.turn('usage:m1', 10), Run.finished);
    const cut = bytes.indexOf(Buffer.from('ü')) + 1;
    expect(new Run().read(bytes.subarray(0, 20), bytes.subarray(20, cut), bytes.subarray(cut))).toEqual(
      Run.measured(1, 10),
    );
  });

  it('skips lines that are not data lines and data lines that are not events', () => {
    const run = new Run();
    run.usage.append(Buffer.from(': keep-alive\nevent: message\ndata: [1,2]\n\n'));
    expect(run.read(Run.bytes(Run.started, Run.turn('usage:m1', 10), Run.finished))).toEqual(Run.measured(1, 10));
  });

  it('counts the latest usage of a message once and usage without a message id per event', () => {
    expect(
      Run.report(
        Run.started,
        Run.turn('usage:m1', 10),
        Run.turn('usage:m1', 100),
        Run.turn(undefined, 1),
        Run.turn(undefined, 1),
        Run.finished,
      ),
    ).toEqual(Run.measured(3, 102));
  });

  it('measures a run that ends with RUN_ERROR and ignores what follows the end', () => {
    expect(Run.report(Run.started, Run.turn('usage:m1', 10), { type: 'RUN_ERROR' }, Run.turn('usage:m2', 5))).toEqual(
      Run.measured(1, 10),
    );
  });

  it.each([
    { name: 'nothing was read', events: [] },
    { name: 'the run never started', events: [Run.turn('usage:m1', 10), Run.finished] },
  ])('has no report when $name', ({ events }) => {
    expect(Run.report(...events)).toBeUndefined();
  });

  it('has no report when a line before the start is not JSON, whatever follows', () => {
    const run = new Run();
    run.usage.append(Buffer.from('data: not json\n'));
    expect(run.read(Run.bytes(Run.started, Run.turn('usage:m1', 10), Run.finished))).toBeUndefined();
  });

  it.each([
    {
      name: 'another run started',
      events: [{ type: 'RUN_STARTED', runId: 'another-run' }, Run.turn('usage:m1', 10), Run.finished],
    },
    { name: 'the stream ends before the run finishes', events: [Run.started, Run.turn('usage:m1', 10)] },
    { name: 'the run finishes without a usage event', events: [Run.started, Run.finished] },
    {
      name: 'a user message joins the run',
      events: [
        Run.started,
        Run.turn('usage:m1', 10),
        { type: 'TEXT_MESSAGE_START', messageId: 'u2', role: 'user' },
        Run.finished,
      ],
    },
    {
      name: 'a usage event has an unexpected shape',
      events: [
        Run.started,
        Run.turn('usage:m1', 10),
        { type: 'ACTIVITY_SNAPSHOT', activityType: 'pi.turn_usage', content: { input: 'many' } },
        Run.finished,
      ],
    },
  ])('reports the usage as unavailable when $name', ({ events }) => {
    expect(Run.report(...events)).toEqual(Run.unavailable);
  });

  it('reports the usage as unavailable when a line after the start is not JSON', () => {
    const run = new Run();
    run.usage.append(Run.bytes(Run.started, Run.turn('usage:m1', 10)));
    run.usage.append(Buffer.from('data: not json\n'));
    expect(run.read(Run.bytes(Run.finished))).toEqual(Run.unavailable);
  });
});
