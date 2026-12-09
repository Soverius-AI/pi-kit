import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { RUNNER_RESULT_MAX_BYTES, RunnerResult, type RunnerWorkInput } from '@pi-kit/remote-protocol';

export class JobExchange {
  static readonly pollMs = 200;

  constructor(private readonly root: string) {}

  offerWork(work: RunnerWorkInput): Promise<void> {
    return this.write('work.json', work);
  }

  async takeWork(wait: boolean, signal: AbortSignal): Promise<unknown | undefined> {
    let work = await this.read('work.json');
    while (work === undefined && wait && !signal.aborted) {
      await sleep(JobExchange.pollMs, undefined, { signal });
      work = await this.read('work.json');
    }
    signal.throwIfAborted();
    if (work !== undefined) await unlink(join(this.root, 'work.json'));
    return work;
  }

  offerResult(result: RunnerResult): Promise<void> {
    return this.write('result.json', result);
  }

  async takeResult(signal: AbortSignal, withinMs?: number): Promise<RunnerResult | undefined> {
    const deadline = withinMs === undefined ? Infinity : Date.now() + withinMs;
    while (!signal.aborted) {
      const result = await this.read('result.json');
      if (result !== undefined) return RunnerResult.parse(result);
      if (Date.now() >= deadline) return undefined;
      await sleep(JobExchange.pollMs, undefined, { signal });
    }
    throw signal.reason;
  }

  async close(): Promise<void> {
    await writeFile(join(this.root, 'closed'), '', { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  }

  closed(): Promise<void> {
    return access(join(this.root, 'closed'));
  }

  private async read(name: string): Promise<unknown | undefined> {
    const path = join(this.root, name);
    try {
      const entry = await lstat(path);
      if (!entry.isFile()) throw new Error('Invalid runner message.');
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.ino !== entry.ino || stat.dev !== entry.dev || stat.size > RUNNER_RESULT_MAX_BYTES)
          throw new Error('Invalid runner message.');
        const buffer = Buffer.alloc(RUNNER_RESULT_MAX_BYTES + 1);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead > RUNNER_RESULT_MAX_BYTES) throw new Error('Invalid runner message.');
        return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async write(name: string, message: unknown): Promise<void> {
    const temporary = join(this.root, name + '.' + randomBytes(16).toString('hex'));
    await writeFile(temporary, JSON.stringify(message), { mode: 0o600, flag: 'wx' });
    await rename(temporary, join(this.root, name));
  }
}
