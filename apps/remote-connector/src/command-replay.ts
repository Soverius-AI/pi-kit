import { REMOTE_COMMAND_RETRY_WINDOW_MS, type RemoteCommand, type RemoteCommandResult } from '@pi-kit/remote-protocol';
import { createHash } from 'node:crypto';

export interface CommandOutcome {
  result: RemoteCommandResult;
  settled: boolean;
}

export class CommandReplay {
  static readonly capacity = 1000;
  private readonly recent = new Map<
    string,
    { expiresAt: number; intent: string; result: Promise<RemoteCommandResult> }
  >();

  run(
    command: Extract<RemoteCommand, { operationId: string }>,
    perform: () => Promise<CommandOutcome>,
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
    const entry = {
      expiresAt: now + REMOTE_COMMAND_RETRY_WINDOW_MS,
      intent,
      result: perform().then(({ result, settled }) => {
        if (!settled && this.recent.get(key) === entry) this.recent.delete(key);
        return result;
      }),
    };
    this.recent.set(key, entry);
    return entry.result;
  }
}
