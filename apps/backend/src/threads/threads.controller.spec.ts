import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { deferred } from '../testing';
import type { Response } from 'express';
import type { ThreadsEvent } from '@pi-kit/protocol';
import { ThreadsController } from './threads.controller';

describe('thread status stream', () => {
  function stream() {
    const snapshot = deferred<Record<string, never>>();
    let listener!: (event: ThreadsEvent) => void;
    const leave = vi.fn();
    const status = {
      snapshot: () => snapshot.promise,
      subscribe: (next: typeof listener) => {
        listener = next;
        return leave;
      },
    };
    const res = Object.assign(new EventEmitter(), {
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      flushHeaders: vi.fn(),
      write: vi.fn(),
      writableEnded: false,
    });
    const controller = new ThreadsController({} as never, {} as never, status as never);
    const pending = controller.events(res as unknown as Response);
    return { res, leave, listener, pending, finish: snapshot.resolve };
  }

  it('buffers racing changes until after the asynchronous snapshot, then unsubscribes on close', async () => {
    const { res, leave, listener, pending, finish } = stream();
    listener({ type: 'list' });
    expect(res.write).not.toHaveBeenCalled();
    finish({});
    await pending;
    expect(res.write.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      { type: 'snapshot', states: {} },
      { type: 'list' },
    ]);
    res.emit('close');
    expect(leave).toHaveBeenCalledOnce();
  });

  it('unsubscribes if the connection closes while its snapshot is pending', async () => {
    const { res, leave, pending, finish } = stream();
    res.emit('close');
    finish({});
    await pending;
    expect(res.write).not.toHaveBeenCalled();
    expect(leave).toHaveBeenCalledOnce();
  });
});
