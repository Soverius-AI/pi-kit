import type { BashOperations } from '@earendil-works/pi-coding-agent';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

const maxSeconds = Math.floor(2_147_483_647 / 1000);
const args = z.strictObject({
  command: z.string().regex(/\S/),
  timeout_s: z.int().positive().max(maxSeconds).optional(),
});

export const bashTool = {
  name: 'bash',
  description: 'Run a Bash command in the working directory. Returns combined stdout and stderr and the exit code.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      timeout_s: { type: 'integer', minimum: 1, maximum: maxSeconds, description: 'Timeout in seconds (default 120).' },
    },
    required: ['command'],
    additionalProperties: false,
  },
};

/** Select a native Bash explicitly. Windows' system bash.exe would cross into WSL. */
export function localBash(
  create: (options: { shellPath: string }) => BashOperations,
  shellPath?: string,
): BashOperations {
  const windows = process.platform === 'win32';
  const locations = windows
    ? [
        process.env.ProgramFiles,
        process.env['ProgramFiles(x86)'],
        process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
      ]
        .filter((root): root is string => !!root)
        .map((root) => join(root, 'Git', 'bin', 'bash.exe'))
    : ['/bin/bash', '/usr/bin/bash'];
  const file = shellPath ?? locations.find(existsSync);
  if (
    !file ||
    !isAbsolute(file) ||
    !existsSync(file) ||
    (windows && /[\\/](?:system32|sysnative|windowsapps)[\\/]/i.test(file))
  )
    throw new Error(
      windows ? 'Install Git for Windows or specify the absolute path to Git Bash.' : 'Bash is unavailable.',
    );
  return create({ shellPath: file });
}

export type BashCall = { name: string; arguments: unknown; argumentsError?: string; namespace?: string };
export type BashResult = { output: string; isError: boolean };

function commandEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LANG',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SystemRoot',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramFiles',
    'COMSPEC',
    'PATHEXT',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

export async function execute(
  call: BashCall,
  bash: BashOperations,
  cwd: string,
  signal: AbortSignal,
): Promise<BashResult> {
  const parsed = args.safeParse(call.arguments);
  if (call.name !== 'bash' || call.namespace || call.argumentsError !== undefined || !parsed.success) {
    return {
      output: 'Invalid call. Use bash with a nonempty command and optional positive integer timeout_s.',
      isError: true,
    };
  }
  const { command, timeout_s: timeout = 120 } = parsed.data;
  const limit = 64 * 1024;
  const chunks: Buffer[] = [];
  let size = 0;
  let status: string;
  let isError = true;
  signal.throwIfAborted();
  try {
    const { exitCode } = await bash.exec(command, cwd, {
      timeout,
      signal,
      env: commandEnvironment(),
      onData(chunk) {
        if (size < limit) chunks.push(Buffer.from(chunk.subarray(0, limit - size)));
        size += chunk.length;
      },
    });
    status = 'exit code ' + (exitCode ?? 'unknown');
    isError = exitCode !== 0;
  } catch (error) {
    signal.throwIfAborted();
    status =
      error instanceof Error && error.message.startsWith('timeout:')
        ? 'timed out after ' + timeout + 's'
        : 'command failed: ' + (error instanceof Error ? error.message : 'unknown error');
  }
  signal.throwIfAborted();
  const truncated = size > limit ? '\n[output truncated]' : '';
  return { output: Buffer.concat(chunks).toString('utf8') + truncated + '\n[' + status + ']', isError };
}
