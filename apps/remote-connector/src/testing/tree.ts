import type { SessionTree, TreeRow } from '@pi-kit/protocol';
import type { RemoteCommand } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { Connector } from './connector';

export class Tree {
  static readonly route = 'GET /api/threads/thread-1/tree';
  static readonly navigateRoute = 'POST /api/threads/thread-1/navigate';
  static readonly forked = Tree.session([
    Tree.row('root', null, null, { kind: 'root', endId: null }),
    Tree.row('a1', 'root', 1, { timestamp: '2026-01-01T00:00:01Z' }),
    Tree.row('b1', 'a1', 2, { onActivePath: false, timestamp: '2026-01-01T00:00:02Z' }),
    Tree.row('b1x', 'b1', 3, { onActivePath: false, timestamp: '2026-01-01T00:00:03Z' }),
    Tree.row('b2', 'a1', 2, { timestamp: '2026-01-01T00:00:04Z' }),
    Tree.row('b3', 'a1', 2, { onActivePath: false, timestamp: '2026-01-01T00:00:05Z' }),
    Tree.row('c1', 'b2', 3, { timestamp: '2026-01-01T00:00:06Z' }),
  ]);
  static readonly branches = [
    { id: 'a1', turn: 1, index: 0, count: 1 },
    { id: 'b2', turn: 2, index: 1, count: 3, previous: 'b1x-end', next: 'b3-end' },
    { id: 'c1', turn: 3, index: 0, count: 1 },
  ];

  static row(id: string, parentId: string | null, turn: number | null, extra: Partial<TreeRow> = {}): TreeRow {
    return {
      id,
      endId: `${id}-end`,
      parentId,
      kind: 'turn',
      lane: 0,
      parentLane: null,
      through: [],
      forks: [],
      up: false,
      down: false,
      childCount: 0,
      onActivePath: true,
      isLeaf: false,
      tokens: 0,
      preview: id,
      number: String(turn ?? ''),
      turn,
      entryCount: 1,
      sub: [],
      modelChanged: false,
      run: 'root',
      ...extra,
    };
  }

  static session(rows: TreeRow[]): SessionTree {
    return { rows, leafId: null, leafRowId: 'root', lanes: 1, turns: rows.length, forks: 0 };
  }

  static switchTo(target: string): Extract<RemoteCommand, { type: 'switchBranch' }> {
    return { type: 'switchBranch', threadId: Connector.thread, operationId: randomUUID(), target };
  }
}
