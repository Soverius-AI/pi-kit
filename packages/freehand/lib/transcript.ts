import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

const count = z.int().nonnegative();
const price = z.number().nonnegative();
export const usage = z.object({
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  totalTokens: count,
  cost: z.object({ input: price, output: price, cacheRead: price, cacheWrite: price, total: price }),
});
const text = z.object({ type: z.literal('text'), text: z.string(), textSignature: z.string().optional() });
export const image = z.object({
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
  modelCalls: count.default(0),
  toolCalls: count.default(0),
  cacheWrite: count.default(0),
  input: count,
  cached: count,
  output: count,
  context: count,
  costUsd: price,
  costKnown: z.boolean().default(true),
  elapsedMs: count,
});
const checkpoint = z.object({
  version: z.literal(1),
  cwd: z.string(),
  provider: z.string(),
  model: z.string(),
  meter,
  items,
  // Until a provider accepts an edit, keep an independent path back, including every new action.
  fallback: items.optional(),
  pending: items.optional(),
  startedAt: count.optional(),
  // The token count returned for the accepted prefix is more reliable than an estimate.
  measuredPrefix: count.optional(),
  previousHash: z.string(),
  currentHash: z.string(),
  interrupted: z.boolean().default(false),
});
export type Meter = z.infer<typeof meter>;
export type Item = z.infer<typeof message>;
export function user(content: string): Item {
  return { role: 'user', content, timestamp: Date.now() };
}
export function assistant(value: unknown) {
  const parsed = message.parse(value);
  if (parsed.role !== 'assistant') throw new Error('Expected assistant message.');
  return parsed;
}

const maxSize = 32 * 1024 * 1024;
const hash = (data: string) => createHash('sha256').update(data).digest('hex');

// A checkpoint can contain the visible history, the rollback copy and a pending tool batch.
const checkpointLimit = 3 * maxSize + 4096;
class InvalidFile extends Error {}

async function read(path: string, limit = maxSize): Promise<string | undefined> {
  const file = await lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
    return undefined;
  });
  if (!file) return;
  if (!file.isFile() || file.nlink !== 1 || file.size > limit)
    throw new InvalidFile('Expected a private session file within the size limit.');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await handle.stat();
    if (file.ino !== current.ino || file.dev !== current.dev || current.nlink !== 1 || current.size > limit)
      throw new InvalidFile('Session file was replaced.');
    const bytes = Buffer.alloc(current.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new InvalidFile('Session file changed during read.');
      offset += bytesRead;
    }
    if ((await handle.stat()).size !== current.size) throw new InvalidFile('Session file changed during read.');
    return bytes.toString('utf8');
  } finally {
    await handle.close();
  }
}

async function replace(path: string, value: string, limit = maxSize) {
  if (Buffer.byteLength(value) > limit) throw new Error('Freehand session exceeds the file size limit.');
  const tmp = path + '.' + randomUUID();
  try {
    await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, path);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
        // Windows file scanners can hold a short-lived handle across replacement.
        await delay(20 * 2 ** attempt);
      }
    }
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Per-process exclusion complements the host's durable thread lock. */
const active = new Set<string>();

export async function withTranscript<T>(
  options: {
    cwd: string;
    sessionDir: string;
    model: { provider: string; id: string };
    requireExisting?: boolean;
    initialMessages?: readonly Item[];
  },
  run: (transcript: Transcript) => Promise<T>,
): Promise<T> {
  if (!isAbsolute(options.cwd) || !isAbsolute(options.sessionDir))
    throw new Error('Expected absolute working and session directories.');
  const cwd = await realpath(options.cwd);
  if (!options.requireExisting) await mkdir(options.sessionDir, { recursive: true, mode: 0o700 });
  const folder = await lstat(options.sessionDir).catch((error: NodeJS.ErrnoException) => {
    if (options.requireExisting && error.code === 'ENOENT')
      throw new Error('Missing Freehand checkpoint. Start a new thread.');
    throw error;
  });
  if (!folder.isDirectory()) throw new Error('Expected a private Freehand session directory.');
  const dir = await realpath(options.sessionDir);
  const local = relative(cwd, dir);
  if (!(local === '..' || local.startsWith('..' + sep) || isAbsolute(local)))
    throw new Error('Use a private session directory outside the project.');
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
  if (active.has(key)) throw new Error('Freehand session is already running.');
  active.add(key);
  try {
    const path = join(dir, 'transcript.json');
    const saved = await read(join(dir, 'state.json'), checkpointLimit);
    if (options.requireExisting && !saved) throw new Error('Missing Freehand checkpoint. Start a new thread.');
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
            items: options.initialMessages ? items.parse(options.initialMessages) : [],
            previousHash: '',
            currentHash: '',
            interrupted: false,
            meter: meter.parse({ turn: 0, input: 0, cached: 0, output: 0, context: 0, costUsd: 0, elapsedMs: 0 }),
          }
        : checkpoint.parse(JSON.parse(saved));
    if (state.cwd !== cwd || state.provider !== provider || state.model !== model)
      throw new Error('Freehand session belongs to a different directory or model.');
    state.startedAt ??= Math.max(0, Date.now() - state.meter.elapsedMs);
    state.meter.modelCalls = Math.max(state.meter.turn, state.meter.modelCalls);
    return await run(new Transcript(path, join(dir, 'state.json'), state));
  } finally {
    active.delete(key);
  }
}

export class Transcript {
  private digest = '';
  constructor(
    readonly path: string,
    private readonly checkpointPath: string,
    readonly state: z.infer<typeof checkpoint>,
  ) {}

  /** Adopt the edited prefix before appending this turn's reply and results. */
  async reload(): Promise<'unchanged' | 'edited' | 'invalid'> {
    let data;
    try {
      data = await read(this.path);
    } catch (error) {
      if (!(error instanceof InvalidFile) && (error as NodeJS.ErrnoException).code !== 'ELOOP') throw error;
      // The editable file is expendable. Never relax checks on the authoritative checkpoint.
      this.digest = '';
      return 'invalid';
    }
    if (data === undefined) return 'unchanged';
    const opening = !this.digest;
    this.digest = hash(data);
    // A crash between renames leaves the previous file beside a newer checkpoint.
    // During a live run an identical edit (such as clearing history twice) is still intentional.
    if ((opening && this.digest === this.state.previousHash) || this.digest === this.state.currentHash)
      return 'unchanged';
    try {
      const parsed = JSON.parse(data);
      this.stage(items.parse(Array.isArray(parsed) ? parsed : parsed.items));
      return 'edited';
    } catch {
      return 'invalid';
    }
  }

  stage(next: Item[]) {
    this.state.fallback ??= this.state.items;
    this.state.items = next;
    delete this.state.measuredPrefix;
  }

  append(...tail: Item[]) {
    this.state.items.push(...tail);
    this.state.fallback?.push(...tail);
  }

  revert() {
    if (!this.state.fallback) return false;
    this.state.items = this.state.fallback;
    delete this.state.fallback;
    delete this.state.measuredPrefix;
    return true;
  }

  repairBlocks(kind: 'image' | 'thinking') {
    let changed = false;
    const repaired: Item[] = [];
    for (const entry of this.state.items) {
      if (typeof entry.content === 'string' || !entry.content.some((block) => block.type === kind)) {
        repaired.push(entry);
        continue;
      }
      changed = true;
      if (entry.role === 'assistant') {
        const content = entry.content.filter((block) => block.type !== 'thinking');
        if (content.length) repaired.push({ ...entry, content });
      } else {
        const content = entry.content.map((block) =>
          block.type === 'image' ? { type: 'text' as const, text: '[image rejected by provider]' } : block,
        );
        repaired.push({ ...entry, content });
      }
    }
    if (changed) this.stage(repaired);
    return changed;
  }

  async archive() {
    const archive = join(dirname(this.path), 'compaction-' + randomUUID() + '.json');
    await replace(archive, JSON.stringify({ items: this.state.items }));
    return archive;
  }

  // The pending batch has a result placeholder for every call. It is never executed on startup.
  async checkpoint() {
    await replace(this.checkpointPath, JSON.stringify(this.state), checkpointLimit);
  }

  async save() {
    this.state.previousHash = this.digest;
    let data = JSON.stringify({ items: this.state.items });
    if (Buffer.byteLength(data) > maxSize && this.revert()) {
      this.append(user('[harness] Transcript edit exceeded the size limit. Kept the previous history.'));
      data = JSON.stringify({ items: this.state.items });
    }
    // Never commit a new checkpoint that cannot be materialized as working memory.
    if (Buffer.byteLength(data) > maxSize)
      throw new Error('Freehand transcript exceeds 32 MiB. Shorten the message or history.');
    this.state.currentHash = hash(data);
    await this.checkpoint();
    await replace(this.path, data);
    this.digest = this.state.currentHash;
  }
}
