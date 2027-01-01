import type { TreeRow } from './tree';

// Undated imported turns still need the same index when the active lane moves.
const byCreation = (a: TreeRow, b: TreeRow) =>
  (a.timestamp ?? '').localeCompare(b.timestamp ?? '') || a.id.localeCompare(b.id);

export function siblingTurns(rows: readonly TreeRow[]) {
  const groups = new Map<string, TreeRow[]>();
  for (const row of rows) {
    if (row.kind !== 'turn' || row.parentId === null) continue;
    const siblings = groups.get(row.parentId);
    if (siblings) siblings.push(row);
    else groups.set(row.parentId, [row]);
  }
  const branches = new Map<string, { index: number; count: number; siblings: TreeRow[] }>();
  for (const siblings of groups.values()) {
    if (siblings.length < 2) continue;
    siblings.sort(byCreation);
    siblings.forEach((row, index) => branches.set(row.id, { index, count: siblings.length, siblings }));
  }
  return branches;
}

export function latestBranchEntry(rows: readonly TreeRow[], start: TreeRow): TreeRow {
  let end = start;
  while (true) {
    const next = rows
      .filter((row) => row.parentId === end.id && row.kind !== 'ghost')
      .sort((a, b) => (b.time ?? b.timestamp ?? '').localeCompare(a.time ?? a.timestamp ?? '') || byCreation(b, a))[0];
    if (!next) return end;
    end = next;
  }
}
