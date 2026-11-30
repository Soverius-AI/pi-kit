import type { TapflowRuntime } from './tapflow-runtime.js';

interface AnsweringHelper {
  proc?: unknown;
  pending?: { timer?: NodeJS.Timeout }[];
  onLine?: (proc: unknown, line: string) => void;
}

export class HelperDeadlines {
  static async release(runtime: TapflowRuntime): Promise<boolean> {
    const loaded = await runtime
      .loadFile<{ GuestHelper?: { prototype?: AnsweringHelper } }>('@tapflowio/ios-agent', 'GuestHelper.js')
      .catch(() => undefined);
    const helper = loaded?.GuestHelper?.prototype;
    const answer = helper?.onLine;
    if (!helper || typeof answer !== 'function') return false;
    helper.onLine = function (this: AnsweringHelper, proc: unknown, line: string): void {
      if (this.proc === proc && line.split(' ')[0] === 'done') clearTimeout(this.pending?.[0]?.timer);
      answer.call(this, proc, line);
    };
    return true;
  }
}
