import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('./cloud-database', () => ({ CloudDatabase: { open: database.open } }));

import { RelayLease } from './relay-lease';

function session({ owned = true, pulse = 'ok' }: { owned?: boolean; pulse?: 'ok' | 'fails' | 'hangs' } = {}) {
  let onclose: (() => void) | undefined;
  const queries: string[] = [];
  const end = vi.fn(async () => undefined);
  const sql = Object.assign(
    async (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      queries.push(text);
      if (text.includes('pg_try_advisory_lock')) return [{ owned }];
      if (pulse === 'fails') throw new Error('connection lost');
      if (pulse === 'hangs') return new Promise(() => undefined);
      return [];
    },
    { end },
  );
  database.open.mockImplementation((_login: unknown, options: { onclose: () => void }) => {
    onclose = options.onclose;
    return sql;
  });
  return { end, queries, close: () => onclose?.() };
}

describe('relay lease', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    database.open.mockReset();
  });

  it('refuses to serve while another relay owns the database', async () => {
    const { end } = session({ owned: false });
    const lost = vi.fn();
    await expect(RelayLease.acquire({ url: 'postgres://fixture' }, lost)).rejects.toThrow(/Another active Cloud relay/);
    expect(end).toHaveBeenCalled();
    expect(lost).not.toHaveBeenCalled();
  });

  it('reports loss once when its session closes and never reacquires the lock', async () => {
    const { close, queries } = session();
    const lost = vi.fn();
    const lease = await RelayLease.acquire({ url: 'postgres://fixture' }, lost);
    expect(lease.isOwned()).toBe(true);
    close();
    close();
    expect(lost).toHaveBeenCalledOnce();
    expect(lease.isOwned()).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(queries.filter((query) => query.includes('pg_try_advisory_lock'))).toHaveLength(1);
    expect(queries).toHaveLength(1);
  });

  it.each(['fails', 'hangs'] as const)('fails closed when a heartbeat %s', async (pulse) => {
    session({ pulse });
    const lost = vi.fn();
    const lease = await RelayLease.acquire({ url: 'postgres://fixture' }, lost);
    await vi.advanceTimersByTimeAsync(3000 + 2500);
    expect(lost).toHaveBeenCalledOnce();
    expect(lease.isOwned()).toBe(false);
  });

  it('keeps ownership while heartbeats answer', async () => {
    const { queries } = session();
    const lost = vi.fn();
    const lease = await RelayLease.acquire({ url: 'postgres://fixture' }, lost);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(queries.filter((query) => query.includes('select 1')).length).toBeGreaterThanOrEqual(3);
    expect(lost).not.toHaveBeenCalled();
    expect(lease.isOwned()).toBe(true);
  });

  it('does not report a deliberate release as lost ownership', async () => {
    const { close, end } = session();
    const lost = vi.fn();
    const lease = await RelayLease.acquire({ url: 'postgres://fixture' }, lost);
    await lease.release();
    close();
    expect(end).toHaveBeenCalled();
    expect(lost).not.toHaveBeenCalled();
    expect(lease.isOwned()).toBe(false);
  });
});
