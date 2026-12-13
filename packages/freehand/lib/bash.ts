import type { BashOperations } from '@earendil-works/pi-coding-agent';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

const maxSeconds = 86400;
const args = z.strictObject({
  command: z.string().regex(/\S/),
  description: z.string().optional(),
  timeout_s: z.preprocess(
    (value) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value),
    z.int().positive().max(maxSeconds).nullish(),
  ),
});

export const bashTool = {
  name: 'bash',
  description:
    'Run a Bash command in the working directory. Returns combined stdout and stderr and the exit code. The host stops the command after timeout_s seconds.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      description: {
        type: 'string',
        description: 'Briefly describe the action in the user’s language. Use active voice and omit shell syntax.',
      },
      timeout_s: {
        type: 'integer',
        minimum: 1,
        maximum: maxSeconds,
        description: 'Timeout in seconds, up to 24 hours.',
      },
    },
    required: ['command', 'description'],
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
    : ['/bin/bash', '/usr/bin/bash', '/run/current-system/sw/bin/bash'];
  if (windows && process.env.USERPROFILE)
    locations.push(join(process.env.USERPROFILE, 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe'));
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
export type BashResult = { output: string; isError: boolean; outputPath?: string };

function commandEnvironment(sessionDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    FREEHAND_SESSION: process.platform === 'win32' ? sessionDir.replaceAll('\\', '/') : sessionDir,
  };
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LANG',
    'TERM',
    'LC_ALL',
    'LC_CTYPE',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SystemRoot',
    'SystemDrive',
    'WINDIR',
    'ProgramData',
    'ProgramW6432',
    'ProgramFiles(x86)',
    'CommonProgramFiles',
    'HOMEDRIVE',
    'HOMEPATH',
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
  sessionDir: string,
  defaultTimeout: number,
  maxChars: number,
): Promise<BashResult> {
  const parsed = args.safeParse(call.arguments);
  if (call.name !== 'bash' || call.namespace || call.argumentsError !== undefined || !parsed.success) {
    return {
      output: 'Invalid call. Use bash with a nonempty command and optional positive integer timeout_s.',
      isError: true,
    };
  }
  const { command, timeout_s } = parsed.data;
  const timeout = timeout_s ?? defaultTimeout;
  const capture = new Capture(sessionDir, maxChars);
  let status: string;
  let isError = true;
  signal.throwIfAborted();
  try {
    const { exitCode } = await bash.exec(command, cwd, {
      timeout,
      signal,
      env: commandEnvironment(sessionDir),
      onData: (chunk) => capture.add(chunk),
    });
    status = 'exit code ' + (exitCode ?? 'unknown');
    isError = exitCode !== 0;
  } catch (error) {
    signal.throwIfAborted();
    status =
      error instanceof Error && error.message.startsWith('timeout:')
        ? 'timed out after ' + timeout + 's'
        : 'command failed: ' + (error instanceof Error ? error.message : 'unknown error');
  } finally {
    capture.close();
  }
  signal.throwIfAborted();
  return {
    output: capture.preview() + '\n[' + status + ']',
    isError,
    ...(capture.outputPath ? { outputPath: capture.outputPath } : {}),
  };
}

// Retain both ends of a long build log. A private spill file lets the model inspect
// the omitted section without repeating a potentially destructive command.
class Capture {
  private static readonly half = 32 * 1024;
  private first = Buffer.alloc(Capture.half);
  private last = Buffer.alloc(Capture.half);
  private size = 0;
  private fd?: number;
  private failed = false;
  outputPath?: string;

  constructor(
    private readonly dir: string,
    private readonly maxChars: number,
  ) {}

  private spill(data: Buffer) {
    if (this.failed) return;
    try {
      if (this.fd === undefined) {
        const path = join(this.dir, 'bash-' + randomUUID() + '.log');
        this.fd = openSync(path, 'wx', 0o600);
        this.outputPath = path;
      }
      writeFileSync(this.fd, data);
    } catch {
      this.failed = true;
      this.outputPath = undefined;
    }
  }

  add(chunk: Buffer) {
    const half = Capture.half;
    if (this.size <= 2 * half && this.size + chunk.length > 2 * half) this.spill(this.buffered());
    if (this.size + chunk.length > 2 * half) this.spill(chunk);
    if (this.size < half) chunk.copy(this.first, this.size);
    // Ring buffer, including the bytes that overlap the head on short outputs.
    const start = Math.max(0, chunk.length - half);
    const pos = (this.size + start) % half;
    const copied = chunk.copy(this.last, pos, start);
    if (start + copied < chunk.length) chunk.copy(this.last, 0, start + copied);
    this.size += chunk.length;
  }

  private buffered() {
    const half = Capture.half;
    const end = this.size % half;
    if (this.size <= half) return this.first.subarray(0, this.size);
    if (this.size <= 2 * half) return Buffer.concat([this.first, this.last.subarray(0, this.size - half)]);
    return Buffer.concat([this.first, this.last.subarray(end), this.last.subarray(0, end)]);
  }

  close() {
    const data = this.buffered();
    if (this.size === data.length && Array.from(data.toString('utf8')).length > this.maxChars) this.spill(data);
    if (this.fd !== undefined) {
      try {
        closeSync(this.fd);
      } catch {
        this.outputPath = undefined;
      }
    }
  }

  preview() {
    const data = this.buffered();
    const clipped = this.size > data.length;
    const points = Array.from(data.toString('utf8'));
    if (!clipped && points.length <= this.maxChars) return points.join('');
    const half = Math.floor(this.maxChars / 2);
    // Never join the two byte ranges in the middle of a UTF-8 character.
    const head = clipped
      ? Array.from(
          data
            .subarray(0, Capture.half)
            .toString('utf8')
            .replace(/\uFFFD$/, ''),
        )
      : points;
    const tail = clipped
      ? Array.from(
          data
            .subarray(Capture.half)
            .toString('utf8')
            .replace(/^\uFFFD+/, ''),
        )
      : points;
    const file = this.outputPath
      ? '; full output: ' + (process.platform === 'win32' ? this.outputPath.replaceAll('\\', '/') : this.outputPath)
      : '';
    return (
      head.slice(0, half).join('') + '\n[output truncated' + file + ']\n' + tail.slice(-(this.maxChars - half)).join('')
    );
  }
}
