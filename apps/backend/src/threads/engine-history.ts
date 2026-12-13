import type { Message } from '@ag-ui/core';
import { redact } from '@pi-kit/protocol';
import { ConflictException } from '@nestjs/common';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ThreadRow } from '../db/threads.repository';
import { loadPi } from '../pi/load-pi';
import { type ImportedMessage, importedMessage } from '../pi/session-files';
import { sessionMtime } from './session-files';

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

/** Stage alongside the target for an atomic rename, including on Windows. The repository publishes
 * only after it has claimed the unchanged binding. A failed claim never touches the parked tree. */
export async function stageEngineHistory(row: ThreadRow, path: string, turns: EngineTurn[]) {
  const pi = await loadPi();
  const prior = existsSync(path) ? statSync(path) : undefined;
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
    if (prior && row.leafId && row.leafMtime === sessionMtime(path)) manager.branch(row.leafId);
    const display = new Map<string, Message[]>();
    manager.appendCustomEntry('pi-kit.engine-import', { revision: row.engineRevision ?? 0 });
    for (const { portable, display: messages } of turns) {
      const entry = manager.appendMessage(importedMessage(portable));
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
    return {
      display,
      cleanup,
      publish: () => {
        const current = existsSync(path) ? statSync(path) : undefined;
        if (current?.mtimeMs !== prior?.mtimeMs || current?.size !== prior?.size || current?.ino !== prior?.ino)
          throw new ConflictException('The previous Pi session changed while switching engines.');
        renameSync(staged, path);
      },
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
