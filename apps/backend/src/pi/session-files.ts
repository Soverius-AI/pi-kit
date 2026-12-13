import { spawnSync } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { PiSessionEntry } from '@pi-kit/pi-adapter';
import { redact, ThreadTransferOriginSchema, type ThreadTransferOrigin } from '@pi-kit/protocol';
import { loadPi } from './load-pi';
import { readOnlySession } from './read-only-session';

/** A session file read through `SessionManager`: the active branch, root to leaf. */
export interface PiSessionContents {
  id: string;
  path: string | undefined;
  cwd: string;
  name: string | undefined;
  leafId: string | null;
  parentSessionPath: string | undefined;
  entries: PiSessionEntry[];
}

/** The entries of a session (all branches, file order) and its current leaf. */
export interface PiTreeSource {
  entries: PiSessionEntry[];
  leafId: string | null;
  path: string | undefined;
}

export interface NewPiSession {
  id: string;
  /** Where pi writes the file; it does not exist until the session has a message. */
  path: string;
  cwd: string;
}

export interface ImportedMessage {
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

/** Reads a session file without opening an `AgentSession` (no extensions, no MCP servers). */
export async function readSession(path: string): Promise<PiSessionContents> {
  const pi = await loadPi();
  const manager = await readOnlySession(pi, path);
  return {
    id: manager.getSessionId(),
    path,
    cwd: manager.getCwd(),
    name: manager.getSessionName(),
    leafId: manager.getLeafId(),
    parentSessionPath: manager.getHeader()?.parentSession,
    entries: manager.getBranch() as unknown as PiSessionEntry[],
  };
}

/** `leafHint` stands in for the leaf the app last moved to; a session without a file (a draft) is empty. */
export async function readTree(sessionPath: string, leafHint?: string): Promise<PiTreeSource> {
  const pi = await loadPi();
  const manager = await readOnlySession(pi, sessionPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!manager) return { entries: [], leafId: null, path: undefined };
  const leafId = leafHint && manager.getEntry(leafHint) ? leafHint : manager.getLeafId();
  return { entries: manager.getEntries() as unknown as PiSessionEntry[], leafId, path: sessionPath };
}

export async function createSession(cwd: string, id: string): Promise<NewPiSession> {
  const pi = await loadPi();
  const manager = pi.SessionManager.create(cwd, undefined, { id });
  return { id: manager.getSessionId(), path: manager.getSessionFile() as string, cwd };
}

export function importedMessage({ role, text, timestamp }: ImportedMessage) {
  if (role === 'user') return { role, content: text, timestamp } as const;
  return {
    role,
    content: [{ type: 'text' as const, text }],
    timestamp,
    api: 'openai-completions' as const,
    provider: 'imported',
    model: 'history',
    stopReason: 'stop' as const,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

/** Keep Pi's original tree and branch. Only turns added by the other engines belong after this leaf. */
export async function appendHistory(
  id: string,
  path: string,
  leaf: string | null,
  messages: readonly ImportedMessage[],
): Promise<void> {
  const pi = await loadPi();
  const manager = pi.SessionManager.open(path, dirname(path));
  if (manager.getSessionId() !== id) throw new Error('The previous Pi session changed.');
  if (leaf) manager.branch(leaf);
  for (const message of messages) manager.appendMessage(importedMessage(message));
}

/** Writes history into a fresh pi file without opening the source in pi or loading any project resources. */
export async function importHistory(
  cwd: string,
  title: string,
  messages: readonly ImportedMessage[],
  origin: Record<string, unknown>,
  sessionDir?: string,
  id?: string,
): Promise<NewPiSession> {
  const pi = await loadPi();
  const manager = pi.SessionManager.create(cwd, sessionDir, id ? { id } : undefined);
  try {
    manager.appendCustomEntry('pi-kit.import', origin);
    for (const message of messages) manager.appendMessage(importedMessage(message));
    const settings = pi.SettingsManager.create(cwd, pi.getAgentDir(), { projectTrusted: false });
    const provider = settings.getDefaultProvider();
    const model = settings.getDefaultModel();
    if (provider && model) manager.appendModelChange(provider, model);
    manager.appendSessionInfo(redact(title));
    const path = manager.getSessionFile();
    if (!path || !existsSync(path)) throw new Error('The installed pi SDK did not persist the imported conversation.');
    return { id: manager.getSessionId(), path, cwd };
  } catch (error) {
    const path = manager.getSessionFile();
    if (path && existsSync(path)) unlinkSync(path);
    throw error;
  }
}

export const TRANSFER_FILE_PREFIX = 'transfer_';

export async function readTransferOrigin(path: string): Promise<ThreadTransferOrigin | undefined> {
  if (!basename(path).startsWith(TRANSFER_FILE_PREFIX)) return;
  let file;
  try {
    file = await open(path, 'r');
    const prefix = Buffer.alloc(16 * 1024);
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
    const entry = JSON.parse(prefix.subarray(0, bytesRead).toString('utf8').split('\n', 3)[1] ?? '');
    if (entry?.type !== 'custom' || entry.customType !== 'pi-kit.import') return;
    const origin = ThreadTransferOriginSchema.safeParse({ host: entry.data?.source, thread: entry.data?.thread });
    if (origin.success) return origin.data;
    return undefined;
  } catch {
    return undefined;
  } finally {
    await file?.close();
  }
}

/** `/fork` outside the TUI: a new session in `targetCwd` with the source's full history. */
export async function forkSession(sourcePath: string, targetCwd: string): Promise<NewPiSession> {
  const pi = await loadPi();
  const manager = pi.SessionManager.forkFrom(sourcePath, targetCwd);
  return { id: manager.getSessionId(), path: manager.getSessionFile() as string, cwd: targetCwd };
}

/**
 * `/clone`: a new session file holding the path from the root to `entryId` (default: the current leaf). Done on a
 * throwaway manager, because `createBranchedSession` switches its manager over to the new file.
 */
export async function cloneSession(sourcePath: string, entryId?: string): Promise<NewPiSession> {
  const pi = await loadPi();
  const source = pi.SessionManager.open(sourcePath, dirname(sourcePath));
  const leaf = entryId ?? source.getLeafId();
  if (!leaf) throw new Error('The session has no entries to clone.');
  const path = source.createBranchedSession(leaf);
  if (!path) throw new Error('pi did not create a session file.');
  const clone = pi.SessionManager.open(path);
  return { id: clone.getSessionId(), path, cwd: clone.getCwd() };
}

/** Writes `session_info` (what `/name` does); false if there is no file to write to yet. */
export async function nameSession(sessionPath: string, name: string): Promise<boolean> {
  if (!existsSync(sessionPath)) return false;
  const pi = await loadPi();
  pi.SessionManager.open(sessionPath).appendSessionInfo(name);
  return true;
}

/** Removes a session file the way pi's session picker does: `trash` if it is installed, else unlink. */
export function trashSession(path: string): 'trash' | 'unlink' | 'missing' {
  if (!existsSync(path)) return 'missing';
  const args = path.startsWith('-') ? ['--', path] : [path];
  const result = spawnSync('trash', args, { encoding: 'utf-8' });
  if (result.status === 0 || !existsSync(path)) return 'trash';
  unlinkSync(path);
  return 'unlink';
}
