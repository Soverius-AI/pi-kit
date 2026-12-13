import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localBash, runFreehand, type FreehandOptions } from '@pi-kit/freehand';
import { expect, it } from 'vitest';
import { createModelRuntime } from './model-runtime';
import { RunPolicyScope } from './run-policy';

// Explicit opt-in only. Uses the same account and model catalog as the desktop backend.
const modelId = process.env['PI_KIT_FREEHAND_LIVE_MODEL'];
it.runIf(modelId)(
  `Freehand reads a file with openai/${modelId} and recalls it after reopening the session`,
  async () => {
    const signal = AbortSignal.timeout(90_000);
    const pi = await import('@earendil-works/pi-coding-agent');
    const runtime = RunPolicyScope.scopeCredentials(await createModelRuntime(pi, { signal }));
    const model = runtime
      .getAvailableSnapshot()
      .find((m) => m.provider === 'openai' && m.id === modelId && m.api !== 'pi-virtual');
    if (!model) throw new Error(`openai/${modelId} is unavailable in pi-kit's current account.`);

    const root = await realpath(await mkdtemp(join(tmpdir(), 'freehand-live-')));
    try {
      const cwd = join(root, 'workspace');
      await mkdir(cwd);
      const challenge = randomBytes(8).toString('hex');
      const file = join(cwd, 'challenge.txt');
      await writeFile(file, challenge + '\n');
      const shell = localBash(pi.createLocalBashOperations);
      let reads = 0;
      let deltas = '';
      const options: FreehandOptions = {
        model,
        runtime,
        signal,
        cwd,
        sessionDir: join(root, 'session'),
        maxTurns: 2,
        bash: {
          exec(command, directory, opts) {
            if (command.trim() !== 'cat challenge.txt' || directory !== cwd || reads !== 0)
              throw new Error('Only one read of challenge.txt is allowed.');
            reads++;
            return shell.exec('cat challenge.txt', cwd, opts);
          },
        },
        onEvent(event) {
          if (event.type === 'text') deltas += event.delta;
        },
      };
      const first = await runFreehand(
        'Use bash once with exactly `cat challenge.txt`. Reply with only the value in the file.',
        options,
      );
      expect(reads).toBe(1);
      expect(first.text.trim()).toBe(challenge);
      expect(deltas).toContain(challenge);
      expect(first.meter.turn).toBe(2);

      await rm(file);
      const resumed = await runFreehand('Without using any tools, repeat only the value you just read.', {
        ...options,
        maxTurns: 1,
      });
      expect(resumed.text.trim()).toBe(challenge);
      expect(resumed.meter.turn).toBe(3);
      expect(resumed.meter.input).toBeGreaterThan(first.meter.input);
      expect(resumed.meter.output).toBeGreaterThan(first.meter.output);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  100_000,
);
