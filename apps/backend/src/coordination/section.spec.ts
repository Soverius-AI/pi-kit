import { describe, expect, it } from 'vitest';
import { isLeaseActive } from '../db/leases';
import { buildSection, computeNotices, type OtherAgent } from './section';

const NOW = 10_000_000;
const minutes = (n: number) => n * 60_000;

describe('leases', () => {
  it('expire 30 minutes after the last edit', () => {
    expect(isLeaseActive({ at: NOW - minutes(30) + 1 }, NOW)).toBe(true);
    expect(isLeaseActive({ at: NOW - minutes(30) }, NOW)).toBe(false);
    expect(isLeaseActive({ at: NOW - minutes(90) }, NOW)).toBe(false);
  });
});

describe('buildSection', () => {
  const agent = (over: Partial<OtherAgent> = {}): OtherAgent => ({
    title: 'Fix e2e',
    state: 'running',
    relation: 'same-folder',
    branch: null,
    files: [{ path: 'src/a.ts', at: NOW - minutes(2) }],
    ...over,
  });

  it('lists title, state, where it works and the files it edited, with fixed times', () => {
    const text = buildSection([
      agent(),
      agent({
        title: 'Reporting adapter',
        state: 'idle',
        relation: 'worktree',
        branch: 'pi-kit/reporting-adapter',
        files: [],
      }),
    ]) as string;
    expect(text.split('\n')[0]).toBe('Other agents in this workspace');
    expect(text).toContain('- "Fix e2e" (running, this same folder): edited src/a.ts (02:44 UTC).');
    expect(text).toContain(
      '- "Reporting adapter" (idle, its own worktree (branch pi-kit/reporting-adapter)): no recent edits.',
    );
    expect(text).not.toContain('Rules:');
  });

  it('says waiting for input, counts files beyond the first eight, and lists the command line without details', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ path: `f${i}.ts`, at: NOW }));
    const text = buildSection([
      agent({ state: 'waiting', files: many }),
      {
        title: 'pi session',
        state: 'terminal',
        relation: 'same-folder',
        branch: null,
        files: [],
        lastActiveAt: NOW - minutes(4),
      },
    ]) as string;
    expect(text).toContain('(waiting for input, this same folder)');
    expect(text).toContain('and 2 more.');
    expect(text).toContain(
      '- "pi session" (pi in a terminal, this same folder, last active 02:42 UTC): no file details.',
    );
  });
});

describe('computeNotices', () => {
  const lease = (path: string, at: number, title = 'Reporting adapter', threadId = 'o1') => ({
    threadId,
    title,
    path,
    at,
  });

  it('gives one notice per file even when several threads changed it', () => {
    const touched = new Map([['a.ts', NOW - minutes(9)]]);
    const notices = computeNotices({
      touched,
      leases: [
        lease('a.ts', NOW - minutes(2), 'One', 'o1'),
        lease('a.ts', NOW - minutes(1), 'Two', 'o2'),
        lease('a.ts', NOW, 'One', 'o1'),
      ],
      told: new Map(),
    });
    expect(notices).toHaveLength(1);
    expect(notices[0].text).toBe('*One* and *Two* changed `a.ts` since you last read it.');
    expect(notices[0].at).toBe(NOW);
  });

  it('orders notices by when the change happened', () => {
    const touched = new Map([
      ['a.ts', 0],
      ['b.ts', 0],
    ]);
    const notices = computeNotices({ touched, leases: [lease('b.ts', 20), lease('a.ts', 30)], told: new Map() });
    expect(notices.map((n) => n.path)).toEqual(['b.ts', 'a.ts']);
  });
});
