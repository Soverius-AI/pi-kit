import type { SpawnOptions } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

/**
 * The factory of `vi.mock('node:child_process', ...)` in a spec that runs an ACP agent. A hoisted factory imports this
 * file while the modules under test are still loading, so it must not import any of them.
 *
 * Substitute only the executable. Exercise the SDK, stdio, cancellation and OS process lifetime on every platform.
 */
export async function spawnFixtureAgent(original: <T>() => Promise<T>) {
  const child = await original<typeof import('node:child_process')>();
  return {
    ...child,
    spawn: (file: string, args: string[], options: SpawnOptions) => {
      if (file === realpathSync(process.execPath) && (args.length === 0 || args.join(' ') === 'acp')) {
        expect(options.shell).toBe(false);
        expect(options.env?.['PI_KIT_TOKEN']).toBeUndefined();
        return child.spawn(process.execPath, [join(__dirname, 'fixtures/agent.mjs'), ...args], options);
      }
      return child.spawn(file, args, options);
    },
  };
}
