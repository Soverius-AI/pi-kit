import { createHash } from 'node:crypto';
import type { PiHistoryAnchor, ThreadRow } from '../db/threads.repository';
import type { Message } from '@ag-ui/core';
import type { SessionManager } from '@earendil-works/pi-coding-agent';
import { ConflictException } from '@nestjs/common';
import { type PiSessionEntry, sessionToMessages, type SessionToMessagesOptions } from '@pi-kit/pi-adapter';
import { redact, type RedactionPattern, redactValue } from '@pi-kit/protocol';
import { importedMessage } from '../pi/session-files';
import type { HistoryTurn } from './engine-history';
import { isTurn, portableText, turnTime } from './transcript';

export const importMarker = 'pi-kit.engine-import';

/** Written right before the messages of one import. Older files hold only some of the fields. */
export interface ImportMarker {
  threadId?: string;
  revision?: number;
  /** The message IDs the following entries were imported from. */
  sourceIds?: string[];
  /** When each of them was created. Null if that is unknown, which sorts before every dated sibling. */
  turnTimes?: (string | null)[];
}

const markerOf = (entry: PiSessionEntry) =>
  entry.type === 'custom' && entry['customType'] === importMarker
    ? (entry['data'] as ImportMarker | undefined)
    : undefined;

const userTurns = (messages: Message[]) => messages.filter(isTurn).map((message) => message.id);

/** Every root-to-leaf path of a session file, in file order of the leaves. */
function nativeBranches(entries: readonly PiSessionEntry[]): PiSessionEntry[][] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const parents = new Set(entries.map((entry) => entry.parentId));
  return entries
    .filter((entry) => !parents.has(entry.id))
    .map((leaf) => {
      const branch: PiSessionEntry[] = [];
      for (let at: PiSessionEntry | undefined = leaf; at; at = at.parentId ? byId.get(at.parentId) : undefined) {
        if (branch.length >= entries.length) throw new ConflictException('Invalid cycle in Pi history.');
        branch.push(at);
      }
      return branch.reverse();
    });
}

/** Show imported turns in creation order, keeping the native entries and their fingerprints intact. */
export function withTurnTimes(entries: readonly PiSessionEntry[]): readonly PiSessionEntry[] {
  let dated: PiSessionEntry[] | undefined;
  for (const [index, entry] of entries.entries()) {
    const times = markerOf(entry)?.turnTimes;
    if (!Array.isArray(times)) continue;
    for (const [offset, time] of times.entries()) {
      const at = index + offset + 1;
      const imported = entries[at];
      if (!imported || imported.parentId !== entries[at - 1].id || imported.type !== 'message') break;
      if (roleOf(imported) !== 'user') continue;
      dated ??= entries.slice();
      dated[at] = { ...imported, timestamp: typeof time === 'string' ? time : undefined };
    }
  }
  return dated ?? entries;
}

export function nativeMessages(entries: readonly PiSessionEntry[], options?: SessionToMessagesOptions) {
  const messages = sessionToMessages(entries, options);
  const times = new Map(withTurnTimes(entries).map((entry) => [entry.id, entry.timestamp]));
  for (const message of messages) {
    const time = times.get(message.id);
    if (message.role === 'user' && time) message.metadata = { ...message.metadata, piKitTurnAt: time };
  }
  return messages;
}

/** Put the tool cards an earlier import kept in our database back behind their native messages. */
export function withDisplay(messages: Message[], display: ReadonlyMap<string, Message[]>): Message[] {
  return messages.flatMap((message) => {
    const [first, ...rest] = display.get(message.id) ?? [];
    if (!first) return [message];
    return first.role === 'assistant' && message.role === 'assistant' && first.toolCalls?.length
      ? [{ ...message, toolCalls: first.toolCalls }, ...rest]
      : [message, ...rest];
  });
}

/** Whether a turn shows more than the text Pi gets, so that `withDisplay` has something to put back. */
export const hasDisplay = ({ display: [first, ...rest] }: HistoryTurn) =>
  rest.length > 0 || (first.role === 'assistant' && !!first.toolCalls?.length);

/** The transcripts of a Pi session that end in a user turn neither the active transcript nor a longer path shows. */
export function inactivePaths(
  entries: readonly PiSessionEntry[],
  active: Message[],
  display: ReadonlyMap<string, Message[]>,
  options?: SessionToMessagesOptions,
): Message[][] {
  const covered = new Set(userTurns(active));
  const paths = new Map<string, Message[]>();
  for (const branch of nativeBranches(entries)) {
    const messages = withDisplay(nativeMessages(branch, options), display);
    const turns = userTurns(messages);
    const last = turns.pop();
    if (!last) continue;
    for (const id of turns) covered.add(id);
    paths.set(last, messages);
  }
  return [...paths].filter(([last]) => !covered.has(last)).map(([, messages]) => messages);
}

const CONVERSATION = new Set(['message', 'custom_message', 'branch_summary']);
/** A new sibling keeps the settings directly after its shared prefix. */
const SETTINGS = new Set(['compaction', 'model_change', 'thinking_level_change', 'session_info', 'label', 'usage']);

const roleOf = (entry: PiSessionEntry) => (entry['message'] as { role?: string } | undefined)?.role;

function nativeText(entry: PiSessionEntry): string {
  const content = (entry['message'] as { content?: string | { type: string; text?: string }[] } | undefined)?.content;
  return typeof content === 'string' ? content : (content?.map((block) => block.text ?? '').join('') ?? '');
}

function fingerprint(values: readonly unknown[]) {
  const hash = createHash('sha256');
  for (const value of values) hash.update(JSON.stringify(value)).update('\n');
  return hash.digest('hex');
}

const pathIdentity = (turns: HistoryTurn[]) => fingerprint(turns.map((t) => t.display[0].id));

/** Pi can append new entries while parked. Verify the original prefix, including parent links through
 * settings and import markers. Display redaction is independent and no second copy of native text is stored. */
export function anchorPiHistory(entries: readonly PiSessionEntry[], turns: HistoryTurn[]): PiHistoryAnchor | undefined {
  // An open draft holds its settings in memory. Pi writes no file to verify before the first message.
  if (!entries.some((entry) => ['user', 'assistant'].includes(roleOf(entry) ?? ''))) return undefined;
  return { count: entries.length, entries: fingerprint(entries), path: pathIdentity(turns) };
}

/** Append `turns` at the leaf behind a marker that lets a retry recognize them. Returns their native entry IDs. */
export function appendTurns(
  manager: SessionManager,
  row: Pick<ThreadRow, 'id' | 'engineRevision'>,
  turns: HistoryTurn[],
): string[] {
  if (turns.some(({ portable }) => !portable.text.trim()))
    throw new ConflictException('A prompt without text is missing from the Pi session. Nothing was changed.');
  const marker: ImportMarker = {
    threadId: row.id,
    revision: row.engineRevision ?? 0,
    sourceIds: turns.map((turn) => turn.display[0].id),
    turnTimes: turns.map(({ display }) => turnTime(display[0]) ?? null),
  };
  manager.appendCustomEntry(importMarker, marker);
  return turns.map(({ portable }) => manager.appendMessage(importedMessage(portable)));
}

export interface BranchImport {
  inactive: HistoryTurn[][];
  parkedTurns: number;
  patterns?: readonly RedactionPattern[];
  failedPrompts?: ReadonlySet<string>;
}

/** Append missing turns by native or imported ID, sharing prefixes and leaving the active path selected. */
export function importBranches(
  manager: SessionManager,
  row: Pick<ThreadRow, 'id' | 'engineRevision' | 'piAnchor'>,
  active: HistoryTurn[],
  { inactive, parkedTurns, patterns = [], failedPrompts }: BranchImport,
) {
  const paths = [...inactive, active];
  const conflict = () =>
    new ConflictException('The branches of this thread do not match its previous Pi session. Nothing was changed.');
  const entries = () => manager.getEntries() as unknown as PiSessionEntry[];
  const entryOf = (id: string) => manager.getEntry(id) as unknown as PiSessionEntry | undefined;
  const before = entries();
  const anchor = row.piAnchor;
  // Without an anchor the binding is older, or the file holds nothing but our first import.
  const original = anchor ? before.slice(0, anchor.count) : before;
  if (
    anchor &&
    (fingerprint(original) !== anchor.entries ||
      !paths.some((path) => pathIdentity(path.slice(0, parkedTurns)) === anchor.path))
  )
    throw conflict();
  const shown = anchor
    ? undefined
    : new Map(
        nativeBranches(before).flatMap((branch) =>
          sessionToMessages(branch).map((message) => [message.id, message] as const),
        ),
      );
  /** Whether the saved text is the native message, as written or as the event log masks it for this thread. */
  const showsAs = (native: Message | undefined, text: string) =>
    !!native && (redact(portableText(native)) === redact(text) || portableText(redactValue(native, patterns)) === text);

  /** Native entries by the ID of each message they are shown as, such as the further text blocks of an answer. */
  const projected = new Map(
    original.flatMap((entry) => sessionToMessages([entry]).map((message) => [message.id, entry] as const)),
  );
  /** Native entries by the message ID they were imported from. Imports before the anchor are shown under native IDs,
   * so their source IDs no longer name anything and a later message may reuse them. */
  const sources = new Map<string, PiSessionEntry>();
  for (let index = anchor?.count ?? 0; index < before.length; index++) {
    const marker = markerOf(before[index]);
    if (!marker || (marker.threadId && marker.threadId !== row.id)) continue;
    for (const [i, source] of (marker.sourceIds ?? []).entries()) {
      const native = before[index + i + 1];
      if (native?.type !== 'message' || native.parentId !== before[index + i].id) throw conflict();
      if (sources.has(source) || projected.has(source)) throw conflict();
      sources.set(source, native);
    }
  }
  const recovered = new Set([...sources.values()].map((entry) => entry.id));

  const nativeOf = (id: string) => projected.get(id) ?? sources.get(id);
  const descends = (entry: PiSessionEntry, ancestor: string | null) => {
    let at: PiSessionEntry | undefined = entry;
    let remaining = manager.getEntryCount();
    while (at && at.id !== ancestor) {
      if (!remaining--) throw conflict();
      at = at.parentId ? entryOf(at.parentId) : undefined;
    }
    return !!at || ancestor === null;
  };

  /** How many leading turns the session already holds, and the entry the last of them ends on. */
  const locate = (turns: HistoryTurn[]) => {
    let count = 0;
    let end: string | null = null;
    for (const [index, { portable, display }] of turns.entries()) {
      const [first, ...rest] = display;
      const native = nativeOf(first.id);
      if (!native) continue;
      const role = native.type === 'custom_message' ? 'user' : roleOf(native);
      if (index !== count || role !== portable.role || !descends(native, end)) throw conflict();
      // The anchor already verified the original entries, independent of display redaction.
      if (
        (!anchor || !projected.has(first.id)) &&
        redact(nativeText(native)) !== redact(portable.text) &&
        !showsAs(shown?.get(first.id), portable.text)
      )
        throw conflict();
      end = native.id;
      for (const message of rest) {
        const next = nativeOf(message.id);
        if (next && descends(next, end)) end = next.id;
      }
      count++;
    }
    return { count, end };
  };

  /** Settings and hidden context stay with the turn before them. The transcript cannot tell which side a path ends on. */
  const belongsToTurn = (entry: PiSessionEntry) =>
    SETTINGS.has(entry.type) ||
    roleOf(entry) === 'system' ||
    (entry.type === 'custom_message' && entry['display'] !== true);
  const afterSettings = (id: string | null) => {
    const all = entries();
    for (;;) {
      const children = all.filter((entry) => (entry.parentId ?? null) === id);
      if (children.length !== 1 || !belongsToTurn(children[0])) return id;
      id = children[0].id;
    }
  };
  const select = (id: string | null) => (id ? manager.branch(id) : manager.resetLeaf());

  // Older bindings counted prompts that failed while Pi was opening. Recover them only when the log
  // identifies each missing prompt and the file has no continuation that could already contain it.
  const holdsParked = (turns: HistoryTurn[]) => {
    if (turns.length < parkedTurns) return false;
    const { count, end } = locate(turns);
    if (count >= parkedTurns) return true;
    const missing = turns.slice(count, parkedTurns);
    if (!missing.every(({ display: [first] }) => isTurn(first) && failedPrompts?.has(first.id))) return false;
    return !before.some(
      (entry) => entry.id !== end && CONVERSATION.has(entry.type) && !belongsToTurn(entry) && descends(entry, end),
    );
  };
  if (!anchor && parkedTurns > 0 && !paths.some(holdsParked)) throw conflict();

  const display = new Map<string, Message[]>();
  let changed = false;
  for (const turns of paths) {
    const { count, end } = locate(turns);
    const added = turns.slice(count);
    select(afterSettings(end));
    if (added.length) {
      for (const [i, id] of appendTurns(manager, row, added).entries()) {
        const entry = entryOf(id);
        if (!entry) throw conflict();
        sources.set(added[i].display[0].id, entry);
      }
      changed = true;
    }
    for (const turn of turns) {
      const imported = sources.get(turn.display[0].id);
      if (imported && hasDisplay(turn)) display.set(imported.id, turn.display);
    }
  }

  // Pi opens a file on its last entry. Make that the active path, so it survives a lost leaf hint.
  const conversationOf = (id: string | null | undefined) => {
    let at = id ? manager.getEntry(id) : undefined;
    while (at && !CONVERSATION.has(at.type)) at = at.parentId ? manager.getEntry(at.parentId) : undefined;
    return at?.id;
  };
  const tail = entries().at(-1)?.id;
  if (tail && conversationOf(tail) === conversationOf(manager.getLeafId())) manager.branch(tail);
  else {
    appendTurns(manager, row, []);
    changed = true;
  }

  return {
    display,
    changed,
    /** The session held nothing but messages an earlier attempt imported. */
    ownImport: recovered.size > 0 && before.every((entry) => entry.type !== 'message' || recovered.has(entry.id)),
  };
}
