import type { BashOperations, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { bashTool, execute, type BashResult } from './bash.js';
import { freehandPrompt } from './prompt.js';
import { assistant, withTranscript, type Item, type Meter } from './transcript.js';

export { localBash } from './bash.js';
export { freehandPrompt } from './prompt.js';
export type { Item, Meter } from './transcript.js';

export type FreehandEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_start'; id: string; name: string; args: unknown }
  | ({ type: 'tool_end'; id: string } & BashResult)
  | { type: 'transcript'; status: 'edited' | 'invalid' | 'interrupted' }
  | { type: 'meter'; meter: Meter };

export interface FreehandOptions {
  cwd: string;
  /** A private directory per thread, outside the project. */
  sessionDir: string;
  runtime: Pick<ModelRuntime, 'streamSimple'>;
  model: Parameters<ModelRuntime['streamSimple']>[0];
  /** Supplied by the host after applying its command policy. No implicit local fallback. */
  bash: BashOperations;
  signal?: AbortSignal;
  maxTurns?: number;
  onEvent?: (event: FreehandEvent) => void;
}

function statusLine(m: Meter, window: number): string {
  return `[harness] turn ${m.turn} | context ${m.context} / ${window} tokens | total in ${m.input} (cached ${m.cached}) out ${m.output} | $${m.costUsd.toFixed(4)} | ${(m.elapsedMs / 1000).toFixed(1)} s elapsed`;
}

function user(content: string): Item {
  return { role: 'user', content, timestamp: Date.now() };
}

/** Run one user message. Only complete calls from a fresh model response can reach Bash. */
export async function runFreehand(prompt: string, options: FreehandOptions): Promise<{ text: string; meter: Meter }> {
  const { runtime, model, bash, signal = new AbortController().signal, maxTurns = 1000, onEvent } = options;
  signal.throwIfAborted();
  if (!prompt.trim()) throw new Error('Freehand requires a text prompt.');
  if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) throw new RangeError('maxTurns must be a positive integer.');
  return withTranscript(options, async (transcript) => {
    const { state } = transcript;
    const { meter, cwd } = state;
    const systemPrompt = freehandPrompt(
      process.platform === 'win32' ? transcript.path.replaceAll('\\', '/') : transcript.path,
    );
    const started = Date.now() - meter.elapsedMs;
    const refresh = async () => {
      const status = await transcript.reload();
      if (status === 'unchanged') return;
      onEvent?.({ type: 'transcript', status });
      if (status === 'invalid') state.items.push(user('[harness] Invalid transcript edit. Kept the previous history.'));
    };
    await refresh();
    signal.throwIfAborted();
    if (state.interrupted) {
      state.items.push(user('[harness] The previous run stopped during a command. Its effects are unknown.'));
      state.interrupted = false;
      onEvent?.({ type: 'transcript', status: 'interrupted' });
    }
    state.items.push(user(prompt));
    await transcript.save();
    for (let i = 0; i < maxTurns; i++) {
      signal.throwIfAborted();
      const stream = runtime.streamSimple(
        model,
        {
          systemPrompt,
          messages: [...state.items],
          tools: [bashTool],
        },
        { signal },
      );
      let reply: ReturnType<typeof assistant> | undefined;
      for await (const event of stream) {
        signal.throwIfAborted();
        if (event.type === 'text_delta') onEvent?.({ type: 'text', delta: event.delta });
        if (event.type === 'error') throw new Error(event.error.errorMessage ?? 'Model request failed.');
        if (event.type === 'done') {
          if (event.reason === 'deferred') throw new Error('Deferred model responses are unsupported.');
          reply = assistant(event.message);
          break;
        }
      }
      signal.throwIfAborted();
      if (!reply) throw new Error('Model stream ended without a final message.');
      const calls = reply.content.filter((block) => block.type === 'toolCall');
      if (new Set(calls.map((c) => c.id)).size !== calls.length) throw new Error('Duplicate tool call ID.');
      if (calls.length && reply.stopReason === 'length') throw new Error('Incomplete tool call. No command executed.');
      const text = reply.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');
      const { usage } = reply;
      meter.turn++;
      meter.input += usage.input + usage.cacheRead + usage.cacheWrite;
      meter.cached += usage.cacheRead;
      meter.output += usage.output;
      meter.context = usage.totalTokens;
      meter.costUsd += usage.cost.total;

      const results: Item[] = calls.map((call) => ({
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        isError: true,
        content: [{ type: 'text', text: 'Interrupted. Check the workspace before retrying.' }],
        timestamp: Date.now(),
      }));
      if (calls.length) await transcript.beforeCommands();
      try {
        for (const [index, call] of calls.entries()) {
          signal.throwIfAborted();
          onEvent?.({ type: 'tool_start', id: call.id, name: call.name, args: structuredClone(call.arguments) });
          let result: BashResult;
          try {
            result = await execute(call, bash, cwd, signal);
          } catch (error) {
            onEvent?.({ type: 'tool_end', id: call.id, isError: true, output: 'Interrupted.' });
            throw error;
          }
          results[index] = {
            role: 'toolResult',
            toolCallId: call.id,
            toolName: call.name,
            isError: result.isError,
            content: [{ type: 'text', text: result.output }],
            timestamp: Date.now(),
          };
          onEvent?.({ type: 'tool_end', id: call.id, ...result });
        }
      } finally {
        await refresh();
        meter.elapsedMs = Math.max(meter.elapsedMs, Date.now() - started);
        state.items.push(reply, ...results, user(statusLine(meter, model.contextWindow)));
        await transcript.save();
        onEvent?.({ type: 'meter', meter: { ...meter } });
      }
      signal.throwIfAborted();
      if (!calls.length && reply.stopReason !== 'length') return { text, meter: { ...meter } };
    }
    throw new Error('Freehand reached the configured turn limit.');
  });
}
