import { REMOTE_COMMAND_RETRY_WINDOW_MS, type RemoteCommand, type RemoteCommandResult } from '@pi-kit/remote-protocol';
import { createHash } from 'node:crypto';

export interface CommandOutcome {
  result: RemoteCommandResult;
  settled: boolean;
}

/** Replaces what a retry is told once the host decides an operation whose first response had to say unknown. */
export type ReviseResult = (result: RemoteCommandResult) => void;

interface ReplayEntry {
  expiresAt: number;
  intent: string;
  result: Promise<RemoteCommandResult>;
}

export class CommandReplay {
  static readonly capacity = 1000;
  private readonly recent = new Map<string, ReplayEntry>();

  run(
    command: Extract<RemoteCommand, { operationId: string }>,
    perform: (revise: ReviseResult) => Promise<CommandOutcome>,
  ): Promise<RemoteCommandResult> {
    const now = Date.now();
    for (const [id, entry] of this.recent) {
      if (entry.expiresAt <= now) this.recent.delete(id);
    }
    const key = `${command.threadId}/${command.operationId}`;
    const intent = createHash('sha256').update(JSON.stringify(command)).digest('hex');
    const existing = this.recent.get(key);
    if (existing) {
      return existing.intent === intent
        ? existing.result
        : Promise.resolve({
            status: 'rejected',
            message: 'This operation ID was already used for a different command.',
          });
    }
    if (this.recent.size >= CommandReplay.capacity)
      return Promise.resolve({ status: 'rejected', message: 'Too many recent operations on this host.' });
    // Revising this entry, not the key, keeps a late result away from an operation that reused the ID after the window.
    const entry: ReplayEntry = {
      expiresAt: now + REMOTE_COMMAND_RETRY_WINDOW_MS,
      intent,
      result: perform((result) => {
        entry.result = Promise.resolve(result);
      }).then(({ result, settled }) => {
        if (!settled && this.recent.get(key) === entry) this.recent.delete(key);
        return result;
      }),
    };
    this.recent.set(key, entry);
    return entry.result;
  }
}
