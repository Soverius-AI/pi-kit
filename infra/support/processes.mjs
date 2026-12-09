import { setTimeout as delay } from 'node:timers/promises';

export class Processes {
  static async stop(child, grace = 4000) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await Promise.race([exited, delay(grace, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
  }

  static attempt(action) {
    try {
      return action();
    } catch {
      return undefined;
    }
  }
}
