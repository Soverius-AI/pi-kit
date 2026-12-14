import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, watch } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ToolCallUpdate } from '@agentclientprotocol/sdk/experimental/v2';
import type { AcpTask } from '@pi-kit/protocol';
import { z } from 'zod';

const launchInput = z.object({
  Role: z.string().trim().optional(),
  TypeName: z.string().trim().optional(),
  Prompt: z.string().trim().min(1),
});
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const descriptorSchema = z.object({ conversationId: z.string(), state: z.string() });
const message = z.object({
  sender: z.string(),
  recipient: z.string(),
  timestamp: z.string().transform(Date.parse).pipe(z.number().finite()),
  content: z.string().optional(),
  sourceMetadata: z
    .object({
      conversationId: z.string().optional(),
      stepIndex: z.number().optional(),
      tool: z
        .object({
          conversationId: z.string().optional(),
          toolCall: z.object({ id: z.string(), name: z.string() }).optional(),
        })
        .optional(),
    })
    .optional(),
});
const step = z.object({
  step_index: z.number().int(),
  type: z.string(),
  status: z.string(),
  model: z.string().optional(),
  content: z.string().optional(),
  tool_calls: z.array(z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).optional() })).optional(),
});
type Entry = AcpTask['entries'][number];
type Message = z.infer<typeof message>;
type Match = { logs: string; state: string; reply?: Message };
type Launch = { initial: AcpTask; task: AcpTask; current: boolean; match?: Match };
const terminal = (task: AcpTask) => task.state === 'finished' || task.state === 'cancelled';
type Scan = { files: number; bytes: number; signal: AbortSignal };

function parse(value: string) {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

// Only read regular files under the fixed CLI profile. Never follow paths supplied in a message.
async function read(scan: Scan, path: string, tail = false) {
  scan.signal.throwIfAborted();
  if (scan.files-- <= 0 || (await realpath(path)) !== path) return '';
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || (!tail && stat.size > 128 * 1024)) return '';
    // A single tool result can exceed the preview budget. Keep the final complete JSONL records.
    const size = tail ? Math.min(stat.size, 512 * 1024) : stat.size;
    if (size > scan.bytes) return '';
    scan.bytes -= size;
    const buffer = Buffer.alloc(size);
    const offset = stat.size - size;
    const { bytesRead } = await file.read(buffer, 0, size, offset);
    if (bytesRead !== size) return '';
    if (!offset) return buffer.toString('utf8');
    const newline = buffer.indexOf('\n');
    return newline < 0 ? '' : buffer.toString('utf8', newline + 1);
  } finally {
    await file.close();
  }
}

async function records(scan: Scan, directory: string, limit: number) {
  if ((await realpath(directory)) !== directory) return [];
  const names: string[] = [];
  let remaining = 2048;
  for await (const entry of await opendir(directory)) {
    if (scan.signal.aborted || !remaining--) break;
    if (entry.isFile() && entry.name.endsWith('.json') && sessionId.test(entry.name.slice(0, -5)))
      names.push(entry.name);
  }
  if (names.length <= limit) return names;
  // UUID filenames have no chronological order. Prioritize recent records on a long session.
  const times = new Map<string, number>();
  for (const name of names) {
    if (scan.signal.aborted) return [];
    const stat = await lstat(join(directory, name)).catch(() => undefined);
    if (stat) times.set(name, stat.mtimeMs);
  }
  return names.sort((a, b) => (times.get(b) ?? 0) - (times.get(a) ?? 0)).slice(0, limit);
}

async function inbox(scan: Scan, directory: string) {
  const path = join(directory, 'messages');
  const messages: Message[] = [];
  for (const name of await records(scan, path, 256).catch(() => [])) {
    if (scan.files <= 0 || scan.signal.aborted) break;
    const result = message.safeParse(parse(await read(scan, join(path, name)).catch(() => '')));
    if (result.success) messages.push(result.data);
  }
  return messages.sort((a, b) => a.timestamp - b.timestamp);
}

function transcript(contents: string) {
  const entries: Entry[] = [];
  let model: string | undefined;
  const pending: (Entry | undefined)[] = [];
  const clearPending = () => {
    for (const entry of pending) if (entry) entry.status = 'unknown';
    pending.length = 0;
  };
  let finalStep: number | undefined;
  for (const line of contents.split('\n')) {
    const row = step.safeParse(parse(line));
    if (!row.success) continue; // An append may still be in progress.
    const { type, status, content, tool_calls: calls, step_index: index } = row.data;
    finalStep = type === 'PLANNER_RESPONSE' && !calls?.length && status === 'DONE' ? index : undefined;
    if (type === 'PLANNER_RESPONSE') {
      clearPending();
      model = row.data.model?.slice(0, 120) || model;
      for (const [i, call] of (calls ?? []).entries()) {
        // The actual report comes from the parent's inbox. Never display private reasoning.
        if (call.name === 'send_message') {
          pending.push(undefined);
          continue;
        }
        const path = call.args?.['Path'];
        const file = typeof path === 'string' ? (parse(path) ?? path) : undefined;
        const entry: Entry = {
          id: 'tool:' + index + ':' + i,
          kind: 'tool',
          text: (call.name + (typeof file === 'string' ? ' · ' + basename(file) : '')).slice(0, 200),
          status: 'in_progress',
        };
        entries.push(entry);
        pending.push(entry);
      }
    } else if (type === 'GENERIC') {
      const entry = pending.shift();
      if (entry) {
        entry.status = status === 'DONE' ? 'completed' : status.toLowerCase();
        entry.detail = content?.slice(0, 4000);
      }
    }
  }
  return { entries: entries.slice(-50), model, finalStep };
}

/** Modern agy v1 exposes launches over ACP and individual activity in the CLI profile.
 * The view is advisory. It never grants control of a native session or holds the run lock. */
export class AntigravityActivity {
  private readonly launches = new Map<string, Launch>();
  private readonly lifetime = new AbortController();
  private readonly watching = new Map<string, AbortController>();
  private readonly dirty = new Set<string>();
  private profile?: string;
  private timer?: NodeJS.Timeout;
  private reading = false;

  constructor(
    private readonly root: string,
    private readonly changed: () => void,
    private readonly brain?: string,
  ) {}

  get tasks() {
    return [...this.launches.values()].map((item) => item.task);
  }

  launch(call: ToolCallUpdate) {
    if (this.lifetime.signal.aborted) return;
    if (call.name ? call.name !== 'invoke_subagent' : call.title !== 'Run invoke_subagent') return;
    const input = launchInput.safeParse(call.rawInput);
    if (!input.success) return;
    const { Role, TypeName, Prompt } = input.data;
    const key = randomUUID();
    const initial: AcpTask = {
      id: key,
      kind: 'subagent',
      state: 'launched',
      canCancel: false,
      permissions: [],
      title: (Role || TypeName)?.slice(0, 120),
      description: Role && TypeName && TypeName !== Role ? TypeName.slice(0, 120) : undefined,
      entries: [{ id: key, kind: 'task', text: Prompt.slice(0, 4000) }],
    };
    this.launches.set(call.toolCallId, { initial, task: initial, current: true });
    if (this.launches.size > 64) this.launches.delete([...this.launches.keys()][0]);
    this.changed();
    this.schedule();
  }

  finishTurn() {
    for (const launch of this.launches.values()) {
      if (launch.current && !terminal(launch.task)) this.schedule();
      launch.current = false;
    }
  }

  close() {
    this.lifetime.abort();
    clearTimeout(this.timer);
    for (const watcher of this.watching.values()) watcher.abort();
  }

  // A transcript append only invalidates that child. Metadata changes require a fresh correlation.
  private schedule(path = '*') {
    if (this.lifetime.signal.aborted || !sessionId.test(this.root) || !this.launches.size) return;
    const queued = this.dirty.size > 0;
    this.dirty.add(path);
    if (this.reading || queued) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 80).unref();
  }

  private async flush() {
    this.reading = true;
    const paths = new Set(this.dirty);
    this.dirty.clear();
    const scan: Scan = { files: 512, bytes: 8 * 1024 * 1024, signal: this.lifetime.signal };
    try {
      if (paths.has('*')) await this.discover(scan);
      for (const launch of this.launches.values()) {
        if (scan.signal.aborted) return;
        const { match } = launch;
        if (!match || terminal(launch.task) || (!paths.has('*') && !paths.has(match.logs))) continue;
        void this.observe(match.logs, true);
        const contents = await read(scan, join(match.logs, 'transcript.jsonl'), true).catch(() => '');
        if (scan.signal.aborted) return;
        this.publish(launch, project(launch, match, contents));
      }
    } catch {
      // The local profile is optional. Keep the last confirmed activity if a scan fails.
    } finally {
      this.reading = false;
      const active = [...this.launches.values()].filter((item) => !terminal(item.task));
      const logs = new Set(active.map((item) => item.match?.logs));
      for (const [dir, watcher] of this.watching) {
        if (!active.length || (basename(dir) === 'logs' && !logs.has(dir))) watcher.abort();
      }
      if (!scan.signal.aborted) {
        if (this.dirty.size) this.timer = setTimeout(() => void this.flush(), 80).unref();
        else if (active.some((item) => item.current)) this.timer = setTimeout(() => this.schedule(), 1000).unref();
      }
    }
  }

  private publish(launch: Launch, task: AcpTask) {
    if (isDeepStrictEqual(launch.task, task)) return;
    launch.task = task;
    this.changed();
  }

  private async observe(directory: string, log = false) {
    if (this.watching.has(directory) || this.lifetime.signal.aborted) return;
    const controller = new AbortController();
    this.watching.set(directory, controller);
    try {
      if ((await realpath(directory)) !== directory) return;
      for await (const event of watch(directory, { signal: controller.signal, persistent: false })) {
        if (event.filename !== 'read.json') this.schedule(log ? directory : '*');
      }
    } catch {
      // The CLI creates these directories lazily. Retry during the next refresh.
    } finally {
      this.watching.delete(directory);
    }
  }

  private async discover(scan: Scan) {
    const profile = (this.profile ??=
      this.brain ?? join(await realpath(homedir()), '.gemini', 'antigravity-cli', 'brain'));
    const directory = (id: string) => join(profile, id, '.system_generated');
    const parent = directory(this.root);
    const children = join(parent, 'subagents');
    void this.observe(children);
    void this.observe(join(parent, 'messages'));
    const matches = new Map<string, Match | null>();
    const reports = (await inbox(scan, parent)).reverse();
    for (const name of await records(scan, children, 64).catch(() => [])) {
      if (scan.signal.aborted || scan.files <= 0) break;
      const child = name.slice(0, -5);
      const descriptor = descriptorSchema.safeParse(parse(await read(scan, join(children, name)).catch(() => '')));
      if (!descriptor.success || descriptor.data.conversationId !== child) continue;
      const dir = directory(child);
      const instructions = (await inbox(scan, dir)).filter((m) => m.sender === this.root && m.recipient === child);
      const invocation = instructions.find(
        (m) =>
          m.sourceMetadata?.tool?.toolCall?.name === 'invoke_subagent' &&
          m.sourceMetadata.tool.conversationId === this.root,
      );
      const call = invocation?.sourceMetadata?.tool?.toolCall;
      const latest = instructions.at(-1);
      if (!call || !latest || !this.launches.has(call.id)) continue;
      const reply = reports.find(
        (m) =>
          m.recipient === this.root &&
          m.timestamp >= latest.timestamp &&
          (m.sender === child || (m.sender === 'system' && m.sourceMetadata?.conversationId === child)),
      );
      matches.set(
        call.id,
        matches.has(call.id) ? null : { logs: join(dir, 'logs'), state: descriptor.data.state, reply },
      );
    }
    if (scan.signal.aborted) return;
    for (const [key, match] of matches) {
      const launch = this.launches.get(key);
      if (!launch || terminal(launch.task)) continue;
      launch.match = match ?? undefined;
      // Only a positively ambiguous ID invalidates a match. Missing records can be mid-write.
      if (!match) this.publish(launch, launch.initial);
    }
  }
}

function project({ initial, current, task: previous }: Launch, match: Match, contents: string): AcpTask {
  const { reply, state } = match;
  const { entries, model, finalStep } = transcript(contents);
  const task = { ...initial, entries: [...initial.entries, ...entries] };
  if (model) task.description = [task.description, model].filter(Boolean).join(' · ');
  if (!contents) {
    task.description = previous.description;
    task.entries.push(...previous.entries.filter((entry) => entry.kind === 'tool'));
  }
  // An ALIVE child can send interim updates, and can stay ALIVE after its final report.
  if (state === 'SUBAGENT_STATE_KILLED') task.state = 'cancelled';
  else if (reply && finalStep !== undefined && finalStep >= (reply.sourceMetadata?.stepIndex ?? 0))
    task.state = 'finished';
  else task.state = current && state === 'SUBAGENT_STATE_ALIVE' ? 'running' : 'unknown';
  if (reply?.content && task.state !== 'cancelled') {
    task.entries.push({
      id: 'reply',
      kind: task.state === 'finished' ? 'reply' : 'message',
      text: reply.content.slice(0, 4000),
    });
  }
  return task;
}
