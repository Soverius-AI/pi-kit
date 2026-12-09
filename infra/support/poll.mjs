import { setTimeout as delay } from 'node:timers/promises';

export class Poll {
  static async until(description, check, timeout = 45_000) {
    const deadline = Date.now() + timeout;
    let lastError;
    do {
      try {
        const result = await check();
        if (result) return result;
      } catch (error) {
        lastError = error;
      }
      await delay(250);
    } while (Date.now() < deadline);
    throw new Error(`Timed out waiting for ${description}.`, { cause: lastError });
  }
}
