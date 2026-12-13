import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';

const count = z.int().nonnegative();
const price = z.number().nonnegative();
const usage = z.object({
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  totalTokens: count,
  cost: z.object({ input: price, output: price, cacheRead: price, cacheWrite: price, total: price }),
});
const text = z.object({ type: z.literal('text'), text: z.string(), textSignature: z.string().optional() });
const image = z.object({
  type: z.literal('image'),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  data: z.base64().min(1),
});
const thinking = z.object({
  type: z.literal('thinking'),
  thinking: z.string(),
  thinkingSignature: z.string().optional(),
  redacted: z.boolean().optional(),
});
const call = z.object({
  type: z.literal('toolCall'),
  id: z.string().min(1),
  name: z.string(),
  arguments: z.record(z.string(), z.json()),
  argumentsError: z.string().optional(),
  namespace: z.string().optional(),
  thoughtSignature: z.string().optional(),
});
const message = z.discriminatedUnion('role', [
  z.object({
    role: z.literal('user'),
    content: z.union([z.string(), z.array(z.union([text, image]))]),
    timestamp: count,
  }),
  z.object({
    role: z.literal('assistant'),
    content: z.array(z.discriminatedUnion('type', [text, thinking, call])),
    provider: z.string(),
    model: z.string(),
    api: z.string(),
    timestamp: count,
    usage,
    stopReason: z.enum(['toolUse', 'stop', 'length']),
  }),
  z.object({
    role: z.literal('toolResult'),
    toolCallId: z.string(),
    toolName: z.string(),
    content: z.array(z.union([text, image])),
    isError: z.boolean(),
    timestamp: count,
  }),
]);

// Only a model response can request execution. Historical calls are inert and must be paired.
const items = z.array(message).refine((messages) => {
  const pending = new Map<string, string>();
  for (const entry of messages) {
    if (entry.role === 'toolResult') {
      if (pending.get(entry.toolCallId) !== entry.toolName) return false;
      pending.delete(entry.toolCallId);
      continue;
    }
    if (pending.size) return false;
    if (entry.role === 'assistant')
      for (const part of entry.content) {
        if (part.type !== 'toolCall') continue;
        if (pending.has(part.id)) return false;
        pending.set(part.id, part.name);
      }
  }
  return pending.size === 0;
}, 'Unpaired tool calls');

const meter = z.object({
  turn: count,
  input: count,
  cached: count,
  output: count,
  context: count,
  costUsd: price,
  elapsedMs: count,
});
const checkpoint = z.object({
  version: z.literal(1),
  cwd: z.string(),
  provider: z.string(),
  model: z.string(),
  meter,
  items,
  previousHash: z.string(),
  currentHash: z.string(),
  interrupted: z.boolean().default(false),
});
export type Meter = z.infer<typeof meter>;
export type Item = z.infer<typeof message>;
export function assistant(value: unknown) {
  const parsed = message.parse(value);
  if (parsed.role !== 'assistant') throw new Error('Expected assistant message.');
  return parsed;
}

const maxSize = 32 * 1024 * 1024;
const hash = (data: string) => createHash('sha256').update(data).digest('hex');

async function read(path: string): Promise<string | undefined> {
  const file = await lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
    return undefined;
  });
  if (!file) return;
  if (!file.isFile() || file.nlink !== 1 || file.size > maxSize)
    throw new Error('Expected a private session file up to 32 MiB.');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await handle.stat();
    if (file.ino !== current.ino || file.dev !== current.dev) throw new Error('Session file was replaced.');
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

async function replace(path: string, value: string) {
  if (Buffer.byteLength(value) > maxSize) throw new Error('Freehand session exceeds 32 MiB.');
  const tmp = path + '.' + randomUUID();
  try {
    await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Per-process exclusion complements the host's durable thread lock. */
const active = new Set<string>();

export async function withTranscript<T>(
  options: { cwd: string; sessionDir: string; model: { provider: string; id: string } },
  run: (transcript: Transcript) => Promise<T>,
): Promise<T> {
  if (!isAbsolute(options.cwd) || !isAbsolute(options.sessionDir))
    throw new Error('Expected absolute working and session directories.');
  const cwd = await realpath(options.cwd);
  await mkdir(options.sessionDir, { recursive: true, mode: 0o700 });
  const dir = await realpath(options.sessionDir);
  const local = relative(cwd, dir);
  if (!(local === '..' || local.startsWith('..' + sep) || isAbsolute(local)))
    throw new Error('Use a private session directory outside the project.');
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
  if (active.has(key)) throw new Error('Freehand session is already running.');
  active.add(key);
  try {
    const path = join(dir, 'transcript.json');
    const saved = await read(join(dir, 'state.json'));
    const { provider, id: model } = options.model;
    if (saved === undefined && (await read(path)) !== undefined)
      throw new Error('Missing Freehand checkpoint. Refusing to adopt an existing transcript.');
    const state: z.infer<typeof checkpoint> =
      saved === undefined
        ? {
            version: 1,
            cwd,
            provider,
            model,
            items: [],
            previousHash: '',
            currentHash: '',
            interrupted: false,
            meter: { turn: 0, input: 0, cached: 0, output: 0, context: 0, costUsd: 0, elapsedMs: 0 },
          }
        : checkpoint.parse(JSON.parse(saved));
    if (state.cwd !== cwd || state.provider !== provider || state.model !== model)
      throw new Error('Freehand session belongs to a different directory or model.');
    return await run(new Transcript(path, join(dir, 'state.json'), state));
  } finally {
    active.delete(key);
  }
}

class Transcript {
  private digest = '';
  constructor(
    readonly path: string,
    private readonly checkpointPath: string,
    readonly state: z.infer<typeof checkpoint>,
  ) {}

  /** Adopt the edited prefix before appending this turn's reply and results. */
  async reload(): Promise<'unchanged' | 'edited' | 'invalid'> {
    const data = await read(this.path);
    if (data === undefined) return 'unchanged';
    const opening = !this.digest;
    this.digest = hash(data);
    // A crash between renames leaves the previous file beside a newer checkpoint.
    // During a live run an identical edit (such as clearing history twice) is still intentional.
    if ((opening && this.digest === this.state.previousHash) || this.digest === this.state.currentHash)
      return 'unchanged';
    try {
      const parsed = JSON.parse(data);
      this.state.items = items.parse(Array.isArray(parsed) ? parsed : parsed.items);
      return 'edited';
    } catch {
      return 'invalid';
    }
  }

  /** A process loss during a command leaves its effects unknown. Never replay it at startup. */
  async beforeCommands() {
    await replace(this.checkpointPath, JSON.stringify({ ...this.state, interrupted: true }));
  }

  async save() {
    this.state.previousHash = this.digest;
    const data = JSON.stringify({ items: this.state.items });
    this.state.currentHash = hash(data);
    await replace(this.checkpointPath, JSON.stringify(this.state));
    await replace(this.path, data);
    this.digest = this.state.currentHash;
  }
}
