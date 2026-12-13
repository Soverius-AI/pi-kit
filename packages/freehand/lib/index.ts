import type { BashOperations, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { dirname } from 'node:path';
import { execute, type BashResult } from './bash.js';
import { compact, needsCompaction, type CompactionEvent } from './compaction.js';
import {
  ContextLimitError,
  ModelCalls,
  ModelFailure,
  replyText,
  type Reply,
  type RetryReason,
  type Settings,
} from './model.js';
import { freehandPrompt } from './prompt.js';
import { image, user, withTranscript, type Item, type Meter } from './transcript.js';

export { localBash, bashTool } from './bash.js';
export { ContextLimitError, CostLimitError, ModelFailure } from './model.js';
export { freehandPrompt } from './prompt.js';
export type { Item, Meter } from './transcript.js';

export interface ExtendedTools {
  instructions: string;
  tools: { name: string; description: string; parameters: Record<string, unknown> }[];
  /** The extension host also gates Bash, so its permission hooks apply to every tool. */
  execute(
    call: { id: string; name: string; arguments: Record<string, unknown> },
    signal: AbortSignal,
    bash: (args: unknown) => Promise<BashResult>,
    issuingMessage: Reply,
  ): Promise<BashResult & { images?: { type: 'image'; mimeType: string; data: string }[] }>;
}

export type FreehandEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_start'; id: string; name: string; args: unknown }
  | ({ type: 'tool_end'; id: string } & BashResult)
  | { type: 'transcript'; status: 'edited' | 'invalid' | 'interrupted' | 'reverted' }
  | { type: 'retry'; reason: RetryReason; attempt: number; delayMs: number; discardText: boolean }
  | CompactionEvent
  | { type: 'meter'; meter: Meter };

export interface FreehandOptions extends Settings {
  cwd: string;
  /** A private directory per thread, outside the project. */
  sessionDir: string;
  /** A bound host thread must never silently start a replacement session. */
  requireExisting?: boolean;
  /** Seed a fresh checkpoint with prior turns. A saved checkpoint always wins. */
  initialMessages?: readonly Item[];
  /** Called after the initial checkpoint is durable and before submitting the prompt. */
  onReady?: () => Promise<void>;
  runtime: Pick<ModelRuntime, 'streamSimple'>;
  model: Parameters<ModelRuntime['streamSimple']>[0];
  /** Supplied by the host after applying its command policy. No implicit local fallback. */
  bash: BashOperations;
  /** Opt-in only. Without a host Freehand uses the pinned prompt and a single Bash tool. */
  extended?: ExtendedTools;
  /** Drain user messages queued while the previous model/tool round was in flight. */
  takePending?: () => readonly string[];
  signal?: AbortSignal;
  onEvent?: (event: FreehandEvent) => void;
}

function statusLine(m: Meter, window: number): string {
  const size = window > 0 ? ' / ' + window : '';
  const cost = m.costKnown ? ` | $${m.costUsd.toFixed(2)}` : '';
  return `[harness] turn ${m.turn} | context ${m.context}${size} tokens | total in ${m.input} (cached ${m.cached}) out ${m.output}${cost} | ${(m.elapsedMs / 60000).toFixed(1)} min elapsed`;
}

async function refresh(run: ModelCalls) {
  const {
    transcript,
    options: { onEvent },
  } = run;
  const status = await transcript.reload();
  if (status !== 'unchanged') onEvent?.({ type: 'transcript', status });
  if (status === 'invalid') transcript.append(user('[harness] Invalid transcript edit. Kept the previous history.'));
  return status;
}

async function revert(run: ModelCalls) {
  if (!run.transcript.revert()) return false;
  run.transcript.append(
    user(
      '[harness] The provider rejected the edited transcript. Restored the previous history, including new actions.',
    ),
  );
  await run.transcript.save();
  run.options.onEvent?.({ type: 'transcript', status: 'reverted' });
  return true;
}

async function respond(run: ModelCalls, systemPrompt: string) {
  const { transcript } = run;
  let compacted = false;
  let reverted = false;
  let stripped = false;
  for (;;) {
    try {
      return await run.request(systemPrompt, transcript.state.items);
    } catch (error) {
      if (!(error instanceof ModelFailure)) throw error;
      if (!reverted && (error.rejectsEdit || error.overflow) && (await revert(run))) {
        reverted = true;
        continue;
      }
      if (error.overflow) {
        if (!compacted && (await compact(run, 'overflow'))) {
          compacted = true;
          continue;
        }
        throw new ContextLimitError(
          'The conversation exceeds the model context window. Shorten the transcript or start a new session.',
          { cause: error },
        );
      }
      // Some providers reject previously valid media or opaque reasoning signatures.
      // Keep visible text and tool pairs, and attempt at most one repair.
      if (
        !stripped &&
        error.rejectsEdit &&
        /image|vision|multimodal|thinking|reasoning signature/i.test(error.message)
      ) {
        const images = /image|vision|multimodal/i.test(error.message);
        const repaired = transcript.repairBlocks(images ? 'image' : 'thinking');
        if (repaired) {
          stripped = true;
          await transcript.save();
          continue;
        }
      }
      throw error;
    }
  }
}

async function processReply(run: ModelCalls, reply: Reply) {
  const {
    signal,
    config,
    transcript,
    options: { onEvent, bash, model, extended },
  } = run;
  const { state } = transcript;
  const { meter, cwd } = state;
  const calls = reply.content.filter((part) => part.type === 'toolCall');
  const duplicate = new Set(calls.map((c) => c.id)).size !== calls.length;
  if (duplicate || (calls.length && reply.stopReason === 'length')) {
    const problem = duplicate
      ? 'Duplicate tool call ID. Retry with distinct IDs.'
      : 'The tool request was cut off. Retry with a shorter call.';
    transcript.append(user('[harness] ' + problem + ' No command ran.'));
    await transcript.save();
    onEvent?.({ type: 'meter', meter: { ...meter } });
    return;
  }
  const results: Item[] = calls.map((call) => ({
    role: 'toolResult',
    toolCallId: call.id,
    toolName: call.name,
    isError: true,
    content: [{ type: 'text', text: 'Interrupted. Check the workspace before retrying.' }],
    timestamp: Date.now(),
  }));
  try {
    for (const [index, call] of calls.entries()) {
      signal.throwIfAborted();
      state.interrupted = true;
      state.pending = [reply, ...results];
      await transcript.checkpoint();
      signal.throwIfAborted();
      meter.toolCalls++;
      onEvent?.({ type: 'tool_start', id: call.id, name: call.name, args: structuredClone(call.arguments) });
      let result: Awaited<ReturnType<ExtendedTools['execute']>>;
      try {
        const runBash = (args: unknown) =>
          execute(
            { ...call, arguments: args },
            bash,
            cwd,
            signal,
            dirname(transcript.path),
            config.bashTimeoutSeconds,
            config.toolOutputMaxChars,
          );
        if (!extended) result = await runBash(call.arguments);
        else if (
          call.namespace ||
          call.argumentsError !== undefined ||
          (call.name !== 'bash' && !extended.tools.some((tool) => tool.name === call.name))
        ) {
          result = { isError: true, output: 'Invalid or unavailable tool call.' };
        } else {
          result = await extended.execute(structuredClone(call), signal, runBash, structuredClone(reply));
          signal.throwIfAborted();
          // Bash already budgets its preview, preserving the spill path, tail and exit status.
          const limit = config.toolOutputMaxChars;
          if (call.name !== 'bash' && result.output.length > limit) {
            // At most two UTF-16 code units per character. Bound the allocation for large tool results.
            const chars = Array.from(result.output.slice(0, 2 * limit + 1));
            if (chars.length > limit) result = { ...result, output: chars.slice(0, limit).join('') + '\n[truncated]' };
          }
        }
      } catch (error) {
        onEvent?.({ type: 'tool_end', id: call.id, isError: true, output: 'Interrupted.' });
        throw error;
      }
      const images = (result.images ?? []).flatMap((part) => {
        const parsed = image.safeParse(part);
        return parsed.success ? [parsed.data] : [];
      });
      if (images.length < (result.images?.length ?? 0))
        result = { ...result, output: result.output + '\n[Unsupported or invalid images omitted.]' };
      results[index] = {
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        isError: result.isError,
        content: [{ type: 'text', text: result.output }, ...images],
        timestamp: Date.now(),
      };
      state.pending = [reply, ...results];
      await transcript.checkpoint();
      onEvent?.({
        type: 'tool_end',
        id: call.id,
        output: result.output,
        isError: result.isError,
        ...(result.outputPath ? { outputPath: result.outputPath } : {}),
      });
    }
  } finally {
    const status = await refresh(run);
    run.elapsed();
    const line = statusLine(meter, model.contextWindow);
    transcript.append(reply, ...results, user(status === 'edited' ? line + ' | loaded edited transcript' : line));
    state.interrupted = false;
    delete state.pending;
    await transcript.save();
    onEvent?.({ type: 'meter', meter: { ...meter } });
  }
  signal.throwIfAborted();
  if (!calls.length && reply.stopReason !== 'length') return replyText(reply);
  return undefined;
}

/** Run one user message. Only complete calls from a fresh model response can reach Bash. */
export async function runFreehand(prompt: string, options: FreehandOptions): Promise<{ text: string; meter: Meter }> {
  const { signal = new AbortController().signal, onEvent } = options;
  signal.throwIfAborted();
  if (!prompt.trim()) throw new Error('Freehand requires a text prompt.');
  return withTranscript(options, async (transcript) => {
    const run = new ModelCalls(options, transcript, signal);
    const { state } = transcript;
    const { meter } = state;
    const basePrompt = freehandPrompt(
      process.platform === 'win32' ? transcript.path.replaceAll('\\', '/') : transcript.path,
    );
    const systemPrompt = options.extended ? basePrompt + '\n' + options.extended.instructions : basePrompt;
    run.checkBudget();
    const opening = await refresh(run);
    if (opening === 'edited') state.items.push(user('[harness] Loaded your edited transcript.'));
    if (state.interrupted) {
      onEvent?.({ type: 'transcript', status: 'interrupted' });
      transcript.append(
        ...(state.pending ?? []),
        user('[harness] The previous run stopped during a command. Its effects are unknown.'),
      );
      state.interrupted = false;
      delete state.pending;
    }
    signal.throwIfAborted();
    if (options.onReady) {
      // Bind only after a new checkpoint exists. A refused draft must never enter model memory.
      if (!options.requireExisting) await transcript.save();
      await options.onReady();
    }
    transcript.append(user(prompt));
    await transcript.save();
    let empty = 0;
    for (let i = 0; i < run.config.maxTurns; i++) {
      run.checkBudget();
      const status = i ? await refresh(run) : 'unchanged';
      if (status === 'edited') state.items.push(user('[harness] Loaded your edited transcript.'));
      const pending = options.takePending?.().filter((text) => text.trim()) ?? [];
      if (pending.length) transcript.append(...pending.map(user));
      if (status !== 'unchanged' || pending.length) await transcript.save();
      const reason = needsCompaction(run);
      if (reason) await compact(run, reason);
      const reply = await respond(run, systemPrompt);
      if (
        reply.stopReason !== 'length' &&
        !replyText(reply).trim() &&
        !reply.content.some((p) => p.type === 'toolCall')
      ) {
        onEvent?.({ type: 'meter', meter: { ...meter } });
        if (++empty >= 3 || i + 1 >= run.config.maxTurns || !(await run.wait('empty', empty, false)))
          throw new Error('Freehand received no assistant text or tool calls. No final answer was received.');
        continue;
      }
      empty = 0;
      const text = await processReply(run, reply);
      if (text !== undefined) return { text, meter: { ...meter } };
    }
    throw new Error('Freehand reached the configured turn limit.');
  });
}
