import { describe, expect, it, vi } from 'vitest';
import type { PiSessionEntry } from '@pi-kit/pi-adapter';
import { deliverToParent } from './parent-delivery';
import { REPORT_MESSAGE, type ReportMessage } from './thread-host';

const message: ReportMessage = {
  customType: REPORT_MESSAGE,
  content: 'Report from agent "tester": Tests pass.',
  display: true,
  details: { agentId: '7', name: 'tester', ref: 'r1', reportId: 'r1' },
};

/** A parent session as Pi behaves: `sendCustomMessage` records the message as its turn starts and resolves when the turn ends. */
function parent(turn: (record: () => void) => Promise<void>) {
  const entries: PiSessionEntry[] = [];
  const listeners = new Set<(event: unknown) => void>();
  const record = (sent: ReportMessage) => () => {
    entries.push({ type: 'custom_message', id: String(entries.length), ...sent });
    for (const listener of listeners) listener({ type: 'message_end', message: { role: 'custom', ...sent } });
  };
  const sessions = {
    openTree: () => ({ entries, leafId: null }),
    isStreaming: () => true,
    subscribe: (_threadId: string, listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sendCustomMessage: vi.fn((_threadId: string, sent: ReportMessage) => turn(record(sent))),
  };
  return { entries, listeners, sessions: sessions as unknown as Parameters<typeof deliverToParent>[1] };
}

describe('deliverToParent', () => {
  it('keeps a steer pending until recorded, even if the user moved to a different branch', async () => {
    const { entries, sessions } = parent(async () => undefined);
    const opened = {};
    const deliver = deliverToParent(async () => opened, sessions);
    await expect(deliver('t1', message)).resolves.toBe('queued');
    await expect(deliver('t1', message)).resolves.toBe('queued');
    expect(sessions.sendCustomMessage).toHaveBeenCalledTimes(1);
    entries.push({ type: 'custom_message', id: 'old', ...message });
    await expect(deliver('t1', message)).resolves.toBeUndefined();
    expect(sessions.sendCustomMessage).toHaveBeenCalledTimes(1);
  });

  it('is handed over once Pi recorded the message, before the turn it started ends', async () => {
    let endTurn!: () => void;
    const { entries, listeners, sessions } = parent(
      (record) =>
        new Promise<void>((resolve) => {
          record();
          endTurn = resolve;
        }),
    );
    await deliverToParent(async () => ({}), sessions)('t1', message);
    expect(entries).toHaveLength(1);
    expect(listeners.size).toBe(0);
    endTurn();
  });

  it('does not send a message the session already holds, as after a restart that interrupted its settling', async () => {
    const { entries, sessions } = parent(async (record) => record());
    entries.push({ type: 'custom_message', id: 'old', ...message });
    await deliverToParent(async () => ({}), sessions)('t1', message);
    expect(sessions.sendCustomMessage).not.toHaveBeenCalled();
    expect(entries).toHaveLength(1);
  });

  it('sends another message of the same agent', async () => {
    const { entries, sessions } = parent(async (record) => record());
    entries.push({ type: 'custom_message', id: 'old', ...message, details: { ...message.details, ref: 'r0' } });
    await deliverToParent(async () => ({}), sessions)('t1', message);
    expect(entries).toHaveLength(2);
  });

  it('is not handed over when the session does not open or Pi refuses the message before recording it', async () => {
    const { sessions } = parent(async () => {
      throw new Error('No model is available.');
    });
    await expect(
      deliverToParent(async () => {
        throw new Error('The session folder is offline.');
      }, sessions)('t1', message),
    ).rejects.toThrow('offline');
    await expect(deliverToParent(async () => ({}), sessions)('t1', message)).rejects.toThrow('No model');
  });

  it('is handed over when the turn fails after Pi recorded the message', async () => {
    const { entries, sessions } = parent(async (record) => {
      record();
      throw new Error('The provider failed.');
    });
    await expect(deliverToParent(async () => ({}), sessions)('t1', message)).resolves.toBeUndefined();
    expect(entries).toHaveLength(1);
  });
});
