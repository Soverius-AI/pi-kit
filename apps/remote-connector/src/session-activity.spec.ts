import type { RemoteHostResult } from '@pi-kit/remote-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendClient } from './backend-client';
import { SessionActivity } from './session-activity';
import { Connector } from './testing/connector';
import { FakeBackend, type BackendReply } from './testing/fake-backend';

class Activity {
  static readonly route = 'GET /api/threads?archived=1';
  static readonly now = Date.parse('2026-06-15T12:00:00Z');
  static readonly hour = 3_600_000;
  static readonly day = 24 * Activity.hour;
  static readonly unavailable = { status: 'rejected', message: 'Session activity is unavailable on the host.' };

  static thread(id: string, age: number, extra: Record<string, unknown> = {}, state: Record<string, unknown> = {}) {
    return {
      id,
      cwd: '/work/pi-kit',
      title: id,
      updatedAt: Activity.now - age,
      archived: false,
      ...extra,
      state: { activity: 'idle', lastRun: null, summary: null, outcome: null, question: null, ...state },
    };
  }

  static async read(
    reply: BackendReply,
    days: 7 | 30 = 7,
  ): Promise<{ result: RemoteHostResult; backend: FakeBackend }> {
    const backend = await FakeBackend.start();
    backend.reply(Activity.route, reply);
    const activity = new SessionActivity(new BackendClient(backend.port, FakeBackend.token));
    return { result: await activity.read(days), backend };
  }

  static ids(result: RemoteHostResult): string[] {
    if (result.status !== 'sessionActivity') throw new Error(`Expected a report, got ${result.status}.`);
    return result.report.sessions.map(({ id }) => id);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Activity.now);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('readSessionActivity', () => {
  it('reads the thread list, archived threads included, and reports the recent sessions newest first', async () => {
    const { result, backend } = await Activity.read(
      FakeBackend.json([
        Activity.thread('stale', 8 * Activity.day),
        Activity.thread(
          'merged',
          8 * Activity.day,
          { cwd: '/work/site/' },
          { lastRun: 'finished', outcome: { kind: 'merged', at: Activity.now - Activity.hour } },
        ),
        Activity.thread('running', 9 * Activity.day, { archived: true }, { activity: 'running' }),
        Activity.thread(
          'recent',
          2 * Activity.hour,
          { title: '  Ship it  ' },
          {
            lastRun: 'error',
            summary: '  Waiting for review.  ',
            outcome: { kind: 'pr', at: Activity.now - 10 * Activity.day },
          },
        ),
        Activity.thread('untitled', 3 * Activity.hour, { title: null, cwd: '/' }, { summary: '   ' }),
      ]),
    );
    expect(result).toEqual({
      status: 'sessionActivity',
      report: {
        status: 'ready',
        truncated: false,
        sessions: [
          {
            id: 'merged',
            project: 'site',
            title: 'merged',
            updatedAt: Activity.now - 8 * Activity.day,
            activity: 'idle',
            lastRun: 'finished',
            outcome: { kind: 'merged', at: Activity.now - Activity.hour },
          },
          {
            id: 'recent',
            project: 'pi-kit',
            title: 'Ship it',
            updatedAt: Activity.now - 2 * Activity.hour,
            activity: 'idle',
            lastRun: 'error',
            summary: 'Waiting for review.',
          },
          {
            id: 'untitled',
            project: 'Unnamed project',
            title: 'Untitled thread',
            updatedAt: Activity.now - 3 * Activity.hour,
            activity: 'idle',
            lastRun: null,
          },
          {
            id: 'running',
            project: 'pi-kit',
            title: 'running',
            updatedAt: Activity.now - 9 * Activity.day,
            activity: 'running',
            lastRun: null,
          },
        ],
      },
    });
    expect(backend.requests).toEqual([{ method: 'GET', path: '/api/threads?archived=1', headers: Connector.bearer }]);
  });

  it('includes a thread updated exactly at the cutoff and widens the window to 30 days on request', async () => {
    const threads = FakeBackend.json([
      Activity.thread('at-cutoff', 7 * Activity.day),
      Activity.thread('past-cutoff', 7 * Activity.day + 1),
      Activity.thread('last-month', 30 * Activity.day),
      Activity.thread('older', 30 * Activity.day + 1),
    ]);
    expect(Activity.ids((await Activity.read(threads, 7)).result)).toEqual(['at-cutoff']);
    expect(Activity.ids((await Activity.read(threads, 30)).result)).toEqual(['at-cutoff', 'past-cutoff', 'last-month']);
  });

  it('cuts the title to 120, the project to 100 and the summary to 240 characters', async () => {
    const { result } = await Activity.read(
      FakeBackend.json([
        Activity.thread(
          'long',
          Activity.hour,
          { title: 't'.repeat(200), cwd: `/work/${'p'.repeat(150)}` },
          { summary: 's'.repeat(300) },
        ),
      ]),
    );
    expect(result).toMatchObject({
      report: { sessions: [{ title: 't'.repeat(120), project: 'p'.repeat(100), summary: 's'.repeat(240) }] },
    });
  });

  it('reports the first 100 sessions, ties ordered by id, and marks the report as truncated', async () => {
    const { result } = await Activity.read(
      FakeBackend.json(
        Array.from({ length: 101 }, (_, index) => Activity.thread(`t${String(100 - index).padStart(3, '0')}`, 0)),
      ),
    );
    expect(result).toMatchObject({ report: { truncated: true } });
    expect(Activity.ids(result)).toEqual(
      Array.from({ length: 100 }, (_, index) => `t${String(index).padStart(3, '0')}`),
    );
  });

  it.each([
    { name: 'answers with an error status', reply: FakeBackend.json({ message: 'backend detail' }, 500) },
    { name: 'does not know the caller', reply: FakeBackend.json({ message: 'backend detail' }, 401) },
    { name: 'answers with an unexpected shape', reply: FakeBackend.json([{ id: 'thread-1' }]) },
    { name: 'answers with something that is not JSON', reply: FakeBackend.text('<html>proxy</html>') },
  ])('rejects with a fixed text when the backend $name', async ({ reply }) => {
    expect((await Activity.read(reply)).result).toEqual(Activity.unavailable);
  });

  it('rejects with the same text when the backend is unreachable', async () => {
    const backend = await FakeBackend.start();
    await backend.stop();
    const activity = new SessionActivity(new BackendClient(backend.port, FakeBackend.token));
    await expect(activity.read(7)).resolves.toEqual(Activity.unavailable);
  });
});
