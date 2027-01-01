import type { Message, UserMessage } from '@ag-ui/client';
import { type BranchIntent, redact, type RedactionPattern } from '@pi-kit/protocol';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PathChange, ThreadRow } from '../db/threads.repository';
import { isTurn, portableText } from './transcript';

/**
 * Pi's tree only grows, so an entry stays a target wherever the leaf went since the tree was read, the host's own writes
 * included. Only another thread or engine makes a native tree stale.
 */
export function nativeRevision(row: ThreadRow) {
  return JSON.stringify([row.id, row.engineRevision ?? 0]);
}

export function checkRevision(expected: string | undefined, current: string) {
  if (expected !== current) throw new ConflictException('The conversation changed. Refresh the tree before branching.');
}

/** The masked text another engine takes over. An ordinary handoff sends all of it, whatever its size. */
export function portableHistory(messages: Message[], patterns: readonly RedactionPattern[]) {
  return messages.flatMap((message) => {
    if (message.subagentRunId || (message.role !== 'user' && message.role !== 'assistant')) return [];
    const text = portableText(message);
    return text.trim() ? [{ role: message.role, text: redact(text, patterns) }] : [];
  });
}

/** The context of a path the user selects or cuts. Larger ones are refused, never shortened. */
function contextHistory(messages: Message[], patterns: readonly RedactionPattern[]) {
  const history = portableHistory(messages, patterns);
  if (Buffer.byteLength(JSON.stringify(history)) > 256 * 1024)
    throw new ConflictException(
      'This conversation is too large to continue using text context. Choose an earlier turn.',
    );
  return history;
}

export class SavedHistory {
  readonly revision: string;
  constructor(
    row: ThreadRow,
    readonly active: Message[],
    readonly saved: Message[][],
    private readonly patterns: readonly RedactionPattern[] = [],
  ) {
    // Switching paths increments engineRevision. Ordinary prompts advance the active transcript.
    this.revision = createHash('sha256')
      .update(JSON.stringify([row.id, row.engineRevision ?? 0, active]))
      .digest('hex');
  }

  locate(turnId: string) {
    for (const path of [this.active, ...this.saved]) {
      for (const [index, message] of path.entries()) {
        if (message.id === turnId && isTurn(message)) return { path, index, message };
      }
    }
    throw new NotFoundException('The selected user turn no longer exists.');
  }

  /** Preserve every untouched sibling. Selecting or extending a saved path frees its slot for the old head. */
  private park(replaced?: Message[]): PathChange {
    if (replaced === this.active) return { count: this.saved.length };
    return {
      count: this.saved.length + (replaced ? 0 : 1),
      messages: this.active,
      replaceIndex: replaced ? this.saved.indexOf(replaced) : undefined,
    };
  }

  select(turnId: string, revision?: string) {
    checkRevision(revision, this.revision);
    const path = this.saved.find((p) => p.filter(isTurn).at(-1)?.id === turnId);
    if (!path) throw new ConflictException('Select the end of a saved path.');
    contextHistory(path, this.patterns);
    return { messages: path, saved: this.park(path) };
  }

  branch(intent: BranchIntent, user: UserMessage) {
    checkRevision(intent.expectedRevision, this.revision);
    if ([this.active, ...this.saved].some((path) => path.some((m) => m.id === user.id)))
      throw new ConflictException('A replacement prompt needs a new message id.');
    const { path, index } = this.locate(intent.turnId);
    const end = intent.cut === 'before' ? index : path.findIndex((m, i) => i > index && isTurn(m));
    const prefix = path.slice(0, end === -1 ? undefined : end);

    // Appending at the end of a path extends it. A cut inside a path preserves its old suffix as a sibling.
    return {
      context: () => contextHistory(prefix, this.patterns),
      prefix,
      user,
      saved: this.park(prefix.length === path.length ? path : undefined),
    };
  }
}
