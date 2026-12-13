import type { Message } from '@ag-ui/core';
import type { PiSessionEntry } from '@pi-kit/pi-adapter';

/** What a copy takes from its source, read before the copy is made. */
export interface CopySource {
  id: string | undefined;
  sessionPath: string | undefined;
  display: ReadonlyMap<string, Message[]>;
  entries: readonly PiSessionEntry[];
}

const fingerprint = (entry: PiSessionEntry): string => JSON.stringify([entry.type, entry.timestamp, entry['message']]);

/**
 * The display rows (tool cards an engine switch imported beside pi's text) a fork or clone takes along, keyed by the
 * copy's entry IDs and only for entries the copy holds: a clone of one branch leaves the cards of the others behind.
 * pi keeps entry IDs when it copies a session; an entry whose ID changed is found by its content instead. The rows live
 * in the database only, so the copy's file, which is what the model reads, gains nothing.
 */
export function copiedDisplay(
  display: ReadonlyMap<string, Message[]>,
  source: readonly PiSessionEntry[],
  copy: readonly PiSessionEntry[],
): Map<string, Message[]> {
  const sourceById = new Map(source.map((entry) => [entry.id, entry]));
  const copyById = new Map(copy.map((entry) => [entry.id, entry]));
  // `null`: two entries of the copy read the same, so content alone cannot tell which one an ID became.
  const copyByContent = new Map<string, string | null>();
  for (const entry of copy) {
    const key = fingerprint(entry);
    copyByContent.set(key, copyByContent.has(key) ? null : entry.id);
  }
  const copied = new Map<string, Message[]>();
  for (const [id, messages] of display) {
    const original = sourceById.get(id);
    if (!original) continue;
    const key = fingerprint(original);
    const same = copyById.get(id);
    const target = same && fingerprint(same) === key ? id : copyByContent.get(key);
    if (target) copied.set(target, messages);
  }
  return copied;
}
