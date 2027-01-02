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
  const first = Run.turn('usage:m1', 10);
  const anonymous = Run.turn(undefined, 1);
  it.each([
    ['ignores earlier usage', [Run.turn('usage:m0', 1000), Run.started, first, Run.turn('usage:m2', 5)], 2, 15],
    [
      'replaces repeated ids and counts each anonymous event',
      [Run.started, first, Run.turn('usage:m1', 100), anonymous, anonymous],
      3,
      102,
    ],
  ])('%s', (_, events, requests, input) => {
    expect(Run.report(...events, Run.finished)).toEqual(Run.measured(requests, input));
  });

  it('reads events split across chunks, in the middle of a line or of a character', () => {
    const bytes = Run.bytes(Run.started, Run.turn('usage:m1', 10), Run.finished);
    const cut = bytes.indexOf(Buffer.from('ü')) + 1;
    expect(new Run().read(bytes.subarray(0, 20), bytes.subarray(20, cut), bytes.subarray(cut))).toEqual(
      Run.measured(1, 10),
    );
  });

  it.each([
    ['skips non-event lines', ': keep-alive\nevent: message\ndata: [1,2]\n\n', Run.measured(1, 10)],
    ['rejects malformed JSON before the run', 'data: not json\n', undefined],
  ])('%s', (_, prefix, expected) => {
    const run = new Run();
    run.usage.append(Buffer.from(prefix));
    expect(run.read(Run.bytes(Run.started, first, Run.finished))).toStrictEqual(expected);
  });

  it('measures a run that ends with RUN_ERROR and ignores what follows the end', () => {
    expect(Run.report(Run.started, Run.turn('usage:m1', 10), { type: 'RUN_ERROR' }, Run.turn('usage:m2', 5))).toEqual(
      Run.measured(1, 10),
    );
  });

  it('has no usage before a run starts, even if turn events arrive', () => {
    const run = new Run();
    expect(run.usage.report()).toBeUndefined();
    expect(run.read(Run.bytes(first, Run.finished))).toBeUndefined();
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
