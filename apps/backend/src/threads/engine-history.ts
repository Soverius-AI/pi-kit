import type { Message } from '@ag-ui/core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { redact } from '@pi-kit/protocol';
import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { PendingImport, ThreadRow } from '../db/threads.repository';
import { loadPi } from '../pi/load-pi';
import { type ImportedMessage, importedMessage } from '../pi/session-files';
import { sessionMtime } from './session-files';
import { unavailableSession } from './session-presence';

export interface EngineTurn {
  portable: ImportedMessage;
  display: Message[];
}

/** Keep the model-facing text separate from the UI rows following it, including tool call/result pairs. */
export function engineTurns(messages: Message[]): EngineTurn[] {
  const turns: EngineTurn[] = [];
  for (const message of messages) {
    if ((message.role === 'assistant' || message.role === 'user') && !message.subagentRunId) {
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content?.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
      if (text?.trim()) {
        turns.push({ portable: { role: message.role, text, timestamp: Date.now() }, display: [message] });
        continue;
      }
    }
    turns.at(-1)?.display.push(message);
  }
  return turns;
}

const importMarker = 'pi-kit.engine-import';

function digest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function sessionFile(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && !file.isFile()) throw new ConflictException('The Pi session file has been replaced.');
  return file;
}

/** Only remove the exact version we staged, or the prefix present before a retry. */
export function verifyPendingImport(pending: PendingImport): string | undefined {
  let current: string;
  try {
    if (!sessionFile(pending.path)) {
      // A disconnected volume must not count as a successful cleanup.
      readdirSync(dirname(pending.path));
      return undefined;
    }
    current = digest(pending.path);
  } catch (error) {
    if (error instanceof ConflictException) throw error;
    throw unavailableSession();
  }
  if (current !== pending.digest && current !== pending.previousDigest)
    throw new ConflictException(`The pending Pi session was edited. Move ${pending.path} aside before retrying.`);
  return current;
}

/** A first import needs a repeatable destination if the process exits between rename and COMMIT.
 * The SDK has already validated the session ID and chosen the directory for this workspace. */
export function importPath(sessionPath: string, id: string) {
  return join(dirname(sessionPath), 'engine_' + id + '.jsonl');
}

/** SQLite can roll back after the file was published. Recover the native entry IDs so a
 * retry restores the display rows, including tool calls, without appending the same prefix. */
function publishedEntries(branch: SessionEntry[], row: ThreadRow, turns: EngineTurn[]) {
  const recovered: string[] = [];
  const conflict = () => new ConflictException('The published Pi conversation changed before the switch could finish.');
  for (const [index, entry] of branch.entries()) {
    if (entry.type !== 'custom' || entry.customType !== importMarker) continue;
    const data = entry.data as { threadId?: string; revision?: number; sourceIds?: string[] } | undefined;
    if (!data || (data.threadId && data.threadId !== row.id)) continue;
    // A user may have sent more turns or selected another local engine since a failed switch.
    if (
      data.revision !== (row.engineRevision ?? 0) &&
      (!data.sourceIds?.length || data.sourceIds[0] !== turns[recovered.length]?.display[0].id)
    )
      continue;
    // Older files only recorded the revision. Their imported messages directly follow the marker.
    for (let i = 0; data.sourceIds ? i < data.sourceIds.length : branch[index + i + 1]?.type === 'message'; i++) {
      const native = branch[index + i + 1];
      const turn = turns[recovered.length];
      if (
        !turn ||
        native?.type !== 'message' ||
        (data.sourceIds && data.sourceIds[i] !== turn.display[0].id) ||
        native.message.role !== turn.portable.role ||
        !isDeepStrictEqual(native.message.content, importedMessage(turn.portable).content)
      )
        throw conflict();
      recovered.push(native.id);
    }
  }
  return recovered;
}

const fingerprint = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

interface ImportProof {
  session: string;
  name?: string;
  messages: string[];
}

/** A rediscovered file with other content belongs to its current owner. */
export class UnverifiedImport extends ConflictException {
  constructor(path: string) {
    super(`The previous Pi import cannot be verified. Move ${path} aside before retrying.`);
  }
}

/** Keep only fingerprints when storage is offline. The original conversation can then
 * be deleted without mistaking a later CLI edit for an abandoned first import. */
export function legacyImportProof(row: ThreadRow, turns: EngineTurn[]): ImportProof {
  return {
    session: fingerprint(row.id, row.sessionCwd),
    name: row.title ? fingerprint(redact(row.title)) : undefined,
    messages: turns.map((turn) => fingerprint(turn.display[0].id, { ...importedMessage(turn.portable), timestamp: 0 })),
  };
}

/** Verify the SDK header, marker IDs, linear branch and native messages against the
 * deleted thread. Parse the exact bytes we hash without opening the file for writing. */
export function legacyImport(id: string, path: string, proof: ImportProof): PendingImport | undefined {
  let contents: Buffer;
  try {
    if (!sessionFile(path)) return undefined;
    contents = readFileSync(path);
  } catch (error) {
    if (error instanceof ConflictException) throw error;
    throw unavailableSession();
  }
  const conflict = () => new UnverifiedImport(path);
  let entries: SessionEntry[];
  try {
    const [header, ...rest] = contents
      .toString('utf8')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
    if (header.type !== 'session' || header.id !== id || fingerprint(id, header.cwd) !== proof.session)
      throw conflict();
    entries = rest;
  } catch {
    throw conflict();
  }
  let parent: string | null = null;
  let messages = 0,
    named = false,
    modelChanged = false;
  let sources: string[] = [];
  let index = 0;
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || entry.parentId !== parent) throw conflict();
    parent = entry.id;
    if (entry.type === 'message' && entry.message) {
      if (
        index >= sources.length ||
        fingerprint(sources[index++], { ...entry.message, timestamp: 0 }) !== proof.messages[messages++]
      )
        throw conflict();
    } else if (index !== sources.length) throw conflict();
    else if (entry.type === 'custom') {
      const marker = entry.data as { threadId?: string; sourceIds?: unknown };
      if (
        entry.customType !== importMarker ||
        marker?.threadId !== id ||
        !Array.isArray(marker.sourceIds) ||
        !marker.sourceIds.length
      )
        throw conflict();
      sources = marker.sourceIds;
      index = 0;
    } else if (entry.type === 'model_change' && messages && !modelChanged && !named) modelChanged = true;
    else if (entry.type === 'session_info' && messages && !named && fingerprint(entry.name) === proof.name)
      named = true;
    else throw conflict();
  }
  if (!messages || index !== sources.length) throw conflict();
  return { path, revision: 0, digest: createHash('sha256').update(contents).digest('hex'), previousDigest: null };
}

/** Stage alongside the target for an atomic rename, including on Windows. The repository publishes
 * only after it has claimed the unchanged binding. A failed claim never touches the parked tree. */
export async function stageEngineHistory(
  row: ThreadRow,
  path: string,
  turns: EngineTurn[],
  first?: { pending?: PendingImport },
) {
  const pi = await loadPi();
  const previousDigest = first?.pending ? verifyPendingImport(first.pending) : undefined;
  const prior = sessionFile(path);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(dir, '.engine-'));
  const cleanup = () => rmSync(staging, { recursive: true, force: true });
  try {
    const copy = join(staging, 'session.jsonl');
    if (prior) copyFileSync(path, copy);
    const manager = prior
      ? pi.SessionManager.open(copy, staging)
      : pi.SessionManager.create(row.sessionCwd, staging, { id: row.id });
    if (manager.getSessionId() !== row.id) throw new ConflictException('The previous Pi session changed.');
    const published = prior ? publishedEntries(manager.getBranch(), row, turns) : [];
    if (
      first &&
      prior &&
      !previousDigest &&
      (!published.length || manager.getBranch().filter((entry) => entry.type === 'message').length !== published.length)
    )
      throw new ConflictException('The Pi import destination is already in use.');
    if (prior && !published.length && row.leafId && row.leafMtime === sessionMtime(path)) manager.branch(row.leafId);
    const display = new Map<string, Message[]>();
    if (published.length < turns.length)
      manager.appendCustomEntry(importMarker, {
        threadId: row.id,
        revision: row.engineRevision ?? 0,
        sourceIds: turns.slice(published.length).map((turn) => turn.display[0].id),
      });
    for (const [index, { portable, display: messages }] of turns.entries()) {
      const entry = published[index] ?? manager.appendMessage(importedMessage(portable));
      const first = messages[0];
      if (messages.length > 1 || (first.role === 'assistant' && first.toolCalls?.length)) display.set(entry, messages);
    }
    if (!prior) {
      const settings = pi.SettingsManager.create(row.sessionCwd, pi.getAgentDir(), { projectTrusted: false });
      const provider = settings.getDefaultProvider();
      const model = settings.getDefaultModel();
      if (provider && model) manager.appendModelChange(provider, model);
      if (row.title) manager.appendSessionInfo(redact(row.title));
    }
    const staged = manager.getSessionFile();
    if (!staged || !existsSync(staged)) throw new Error('Pi did not persist the imported conversation.');
    const pending = first
      ? {
          path,
          revision: row.engineRevision ?? 0,
          digest: digest(staged),
          previousDigest: previousDigest ?? (prior ? digest(path) : null),
        }
      : undefined;
    return {
      pending,
      display,
      cleanup,
      publish: () => {
        const current = sessionFile(path);
        if (current?.mtimeMs !== prior?.mtimeMs || current?.size !== prior?.size || current?.ino !== prior?.ino)
          throw new ConflictException('The previous Pi session changed while switching engines.');
        if (pending && prior && digest(path) !== pending.previousDigest)
          throw new ConflictException('The Pi import changed while switching engines.');
        if (published.length < turns.length) renameSync(staged, path);
      },
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
