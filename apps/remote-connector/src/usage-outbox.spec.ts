import type { RemoteUsageFrame } from '@pi-kit/remote-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageOutbox } from './usage-outbox';

const frame = (operationId: string) =>
  ({ version: 1, type: 'usage', threadId: 't1', operationId, status: 'unavailable' }) as RemoteUsageFrame;

/** A socket whose buffer is either over the limit (busy) or writable; it records what went out. */
class Transport {
  busy = false;
  readonly sent: string[] = [];
  readonly deliver = (usage: RemoteUsageFrame): boolean => {
    if (this.busy) return false;
    this.sent.push(usage.operationId);
    return true;
  };
}

describe('UsageOutbox', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps a later report behind a held one and drains both in order once the transport recovers', () => {
    const outbox = new UsageOutbox();
    const transport = new Transport();
    outbox.attach(transport.deliver);
    transport.busy = true;
    outbox.report(frame('A'));
    transport.busy = false;
    outbox.report(frame('B'));
    expect(transport.sent).toEqual(['A', 'B']);
    expect(outbox.pending).toBe(0);
  });

  it('retries a held queue while connected, without a new report or a reconnect', () => {
    const outbox = new UsageOutbox();
    const transport = new Transport();
    outbox.attach(transport.deliver);
    transport.busy = true;
    outbox.report(frame('A'));
    outbox.report(frame('B'));
    vi.advanceTimersByTime(UsageOutbox.retryMs);
    expect(transport.sent).toEqual([]);
    transport.busy = false;
    vi.advanceTimersByTime(UsageOutbox.retryMs);
    expect(transport.sent).toEqual(['A', 'B']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops retrying on detach and delivers the held queue in order on the next attachment', () => {
    const outbox = new UsageOutbox();
    const first = new Transport();
    outbox.attach(first.deliver);
    first.busy = true;
    outbox.report(frame('A'));
    outbox.detach();
    expect(vi.getTimerCount()).toBe(0);
    first.busy = false;
    outbox.report(frame('B'));
    vi.advanceTimersByTime(UsageOutbox.retryMs * 4);
    expect(first.sent).toEqual([]);
    const second = new Transport();
    outbox.attach(second.deliver);
    expect(second.sent).toEqual(['A', 'B']);
  });

  it('reports each report it evicts from a full queue, oldest first', () => {
    const overflow = vi.fn();
    const outbox = new UsageOutbox(overflow);
    for (let i = 0; i < UsageOutbox.capacity + 2; i++) outbox.report(frame(`op${i}`));
    expect(outbox.pending).toBe(UsageOutbox.capacity);
    expect(outbox.dropped).toBe(2);
    expect(overflow.mock.calls.map(([dropped, total]) => [dropped.operationId, total])).toEqual([
      ['op0', 1],
      ['op1', 2],
    ]);
    const transport = new Transport();
    outbox.attach(transport.deliver);
    expect(transport.sent[0]).toBe('op2');
    expect(transport.sent).toHaveLength(UsageOutbox.capacity);
  });

  it('sends a report that a writable transport can take even when the queue was full', () => {
    const overflow = vi.fn();
    const outbox = new UsageOutbox(overflow);
    const transport = new Transport();
    transport.busy = true;
    outbox.attach(transport.deliver);
    for (let i = 0; i < UsageOutbox.capacity; i++) outbox.report(frame(`op${i}`));
    transport.busy = false;
    outbox.report(frame('last'));
    expect(overflow).not.toHaveBeenCalled();
    expect(transport.sent).toHaveLength(UsageOutbox.capacity + 1);
    expect(transport.sent.at(-1)).toBe('last');
  });
});
