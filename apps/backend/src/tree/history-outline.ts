import type { Message } from '@ag-ui/client';
import { layoutSessionTree, type SessionTree, type TreeRow } from '@pi-kit/protocol';
import { ConflictException } from '@nestjs/common';

import { isTurn, portableText, turnTime } from '../threads/transcript';

interface Node {
  id: string;
  kind: 'root' | 'turn';
  parent?: Node;
  children: Node[];
  depth: number;
  active: boolean;
  preview: string;
  timestamp?: string;
  sub: TreeRow['sub'];
}

/** Merge saved paths by message identity. Only the active transcript is used for reveal. */
export function buildHistoryOutline(
  messages: readonly Message[],
  saved: Message[][] = [],
  revision?: string,
): SessionTree {
  const root: Node = { id: 'root', kind: 'root', children: [], active: true, depth: 0, preview: 'Start', sub: [] };
  const nodes = new Map<string, Node>();
  let leaf = root;
  for (const path of [...saved, messages]) {
    const active = path === messages;
    let parent = root;
    let sub: TreeRow['sub'] | undefined;
    for (const message of path) {
      if (isTurn(message)) {
        const previous = nodes.get(message.id);
        if (previous && previous.parent !== parent) throw new ConflictException('Ambiguous turn in the saved history.');
        if (previous) {
          parent = previous;
          sub = undefined;
        } else {
          const text = portableText(message).replace(/\s+/g, ' ').trim();
          const node: Node = {
            timestamp: turnTime(message),
            id: message.id,
            kind: 'turn',
            parent,
            children: [],
            active,
            depth: parent.depth + 1,
            preview: text.length > 80 ? text.slice(0, 80) + '…' : text || '(image)',
            sub: [],
          };
          parent.children.push(node);
          nodes.set(message.id, node);
          parent = node;
          sub = node.sub;
        }
        if (active) {
          parent.active = true;
          leaf = parent;
        }
      } else if (sub && message.role === 'assistant' && !message.subagentRunId) {
        for (const call of message.toolCalls ?? []) {
          const name = call.function.name;
          if (name && name !== sub.at(-1)?.name && sub.length < 8) sub.push({ name });
        }
      }
    }
  }
  while (nodes.has(root.id)) root.id += '_';
  const tree = layoutSessionTree(root, leaf, null, (node, pos) => ({
    id: node.id,
    parentId: node.parent?.id ?? null,
    kind: node.kind,
    endId: revision && node.parent ? node.id : null,
    lane: pos.lane,
    parentLane: pos.parentLane,
    through: pos.through,
    forks: pos.forks,
    run: pos.run,
    ...(pos.group ? { group: pos.group.id, groupLetter: pos.group.letter } : {}),
    up: !!node.parent,
    down: false,
    childCount: node.children.length,
    onActivePath: node.active,
    isLeaf: pos.isLeaf,
    tokens: 0,
    entryCount: 0,
    modelChanged: false,
    turn: node.depth || null,
    number: node.depth ? String(node.depth) + pos.letter : '',
    preview: node.preview,
    ...(node.timestamp ? { timestamp: node.timestamp } : {}),
    sub: node.sub,
  }));
  return revision ? { ...tree, branchMode: 'portable', revision } : { ...tree, readOnly: true };
}
