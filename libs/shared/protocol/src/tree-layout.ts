import type { SessionTree, TreeRow } from './tree';

export interface TreeRowPosition {
  lane: number;
  letter: string;
  through: number[];
  forks: number[];
  isLeaf: boolean;
  parentLane: number | null;
  run: string;
  group: { id: string; letter: string } | undefined;
}

interface TreeNode<T> {
  id: string;
  kind: TreeRow['kind'];
  parent?: T;
  children: T[];
  active: boolean;
}

/** Branch letters in the order the branches are met: a, b, ... z, aa, ab, ... */
export function branchLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** Both native and portable trees use the same lane ordering, folding and sibling numbering. */
export function layoutSessionTree<Unit extends TreeNode<Unit>>(
  root: Unit,
  leafUnit: Unit,
  leafId: string | null,
  describe: (unit: Unit, facts: TreeRowPosition) => TreeRow,
  ghost = false,
): SessionTree {
  // ---- order and lanes
  const rows: TreeRow[] = [];
  const busy = new Set<number>([0]);
  const lanesBelow = (parent: number): number => {
    let lane = parent + 1;
    while (busy.has(lane)) lane += 1;
    return lane;
  };
  const laneOf = new Map<Unit, number>();
  let branches = 0;
  let maxLane = ghost ? 1 : 0;
  let leafRowId = root.id;

  interface Group {
    id: string;
    letter: string;
  }
  type Task =
    | { kind: 'unit'; unit: Unit; lane: number; letter: string; run: string; group?: Group }
    | { kind: 'free'; lane: number };
  const stack: Task[] = [{ kind: 'unit', unit: root, lane: 0, letter: '', run: 'root' }];
  while (stack.length > 0) {
    const task = stack.pop() as Task;
    if (task.kind === 'free') {
      busy.delete(task.lane);
      continue;
    }
    const { unit, lane, letter, run, group } = task;
    const isLeaf = unit === leafUnit;
    const primary = isLeaf ? undefined : unit.active ? unit.children.find((c) => c.active) : unit.children.at(-1);
    const side = unit.children.filter((c) => c !== primary);

    const through = [...busy].filter((l) => l !== lane).sort((a, b) => a - b);
    const forks: number[] = [];
    const sideTasks: Task[] = [];
    for (const child of side) {
      const childLane = lanesBelow(lane);
      busy.add(childLane);
      forks.push(childLane);
      maxLane = Math.max(maxLane, childLane);
      const childLetter = branchLetter(branches++);
      // A branch off the active path starts a group (folded into one row); deeper ones belong to the group they hang from.
      const childGroup: Group = unit.active ? { id: child.id, letter: childLetter.toUpperCase() } : (group as Group);
      sideTasks.push({
        kind: 'unit',
        unit: child,
        lane: childLane,
        letter: childLetter,
        run: child.id,
        group: childGroup,
      });
    }
    const row = describe(unit, {
      lane,
      letter,
      through,
      forks,
      isLeaf,
      parentLane: unit.parent ? (laneOf.get(unit.parent) as number) : null,
      run,
      group,
    });
    laneOf.set(unit, lane);
    row.down = unit.children.length > 0 || (ghost && isLeaf);
    rows.push(row);
    if (isLeaf) {
      leafRowId = row.id;
      if (ghost)
        rows.push({
          id: 'ghost',
          endId: null,
          parentId: row.id,
          kind: 'ghost',
          lane: 0,
          parentLane: lane,
          through: [...busy].filter((l) => l !== 0).sort((a, b) => a - b),
          forks: [],
          up: true,
          down: false,
          childCount: 0,
          onActivePath: true,
          isLeaf: false,
          tokens: 0,
          preview: 'Next turn goes here',
          number: '',
          turn: null,
          entryCount: 0,
          sub: [],
          modelChanged: false,
          run: 'root',
        });
      busy.delete(0);
    }

    // Stack is last in, first out: the continuing branch is pushed first so it is emitted after the side branches.
    if (primary)
      stack.push({ kind: 'unit', unit: primary, lane, letter, run, ...(group && !unit.active ? { group } : {}) });
    for (const t of sideTasks.reverse()) {
      stack.push({ kind: 'free', lane: t.lane });
      stack.push(t);
    }
  }

  // Forks are counted over the units, so the sidebar and the panel agree.
  const allUnits: Unit[] = [];
  const walk: Unit[] = [root];
  while (walk.length > 0) {
    const u = walk.pop() as Unit;
    allUnits.push(u);
    walk.push(...u.children);
  }
  const forks = allUnits.reduce((sum, u) => sum + Math.max(0, u.children.length - 1), 0);
  const turns = allUnits.filter((u) => u.kind === 'turn').length;

  return { rows, leafId, leafRowId, lanes: maxLane + 1, turns, forks };
}
