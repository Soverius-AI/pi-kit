import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { bashTool } from './bash.js';
import type { FreehandOptions } from './index.js';
import { assistant, usage, type Item, type Transcript } from './transcript.js';

const positive = z.int().positive();
const count = z.int().nonnegative();
const rate = z.number().nonnegative();
export const settings = z.object({
  maxTurns: positive.default(1000),
  maxCostUsd: z.number().positive().optional(),
  pricingPerToken: z
    .object({ input: rate, output: rate, cacheRead: rate.optional(), cacheWrite: rate.optional() })
    .strict()
    .optional(),
  bashTimeoutSeconds: positive.max(86400).default(120),
  toolOutputMaxChars: positive.default(40000),
  requestMaxRetries: count.max(100).default(4),
  streamMaxRetries: count.max(100).default(5),
  retryBudgetMs: count.optional(),
  retryDelayMs: count.max(60000).default(1000),
  compaction: z
    .object({
      enabled: z.boolean().default(false),
      thresholdTokens: positive.optional(),
      reserveTokens: count.default(16384),
      keepRecentTokens: count.default(20000),
    })
    .strict()
    .prefault({}),
});
export type Settings = z.input<typeof settings>;
export type Reply = ReturnType<typeof assistant>;
export type RetryReason = 'request' | 'stream' | 'empty';

export class ModelFailure extends Error {
  readonly status?: number;
  constructor(
    message: string,
    status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.status =
      status && status >= 400 ? status : Number(message.match(/^(?:HTTP\s*)?([45]\d\d)\b/i)?.[1]) || undefined;
  }
  get overflow() {
    return (
      this.status === 413 ||
      (!/rate limit|too many requests|throttl/i.test(this.message) &&
        /context[_ ](?:length|window).*(?:exceed|limit)|exceeds.*context (?:window|length)|maximum context|prompt (?:is )?too long|input token count.*exceeds|maximum prompt length|exceeded model token limit|reduce the length of the messages|exceeds the available context size/i.test(
          this.message,
        ))
    );
  }
  get rejectsEdit() {
    if (this.status && ![400, 422].includes(this.status)) return false;
    if (/\beffort\b|reasoning_effort|invalid (?:tool schema|model)|tools\[/i.test(this.message)) return false;
    return (
      this.status === 400 ||
      /(?:messages|input)(?:\[\d+\]|\.\d+)\.content|no tool call found|unpaired tool|tool (?:result|call).*?(?:missing|match)|invalid (?:image|thinking)|(?:image|thinking).*?(?:invalid|unsupported|signature)/i.test(
        this.message,
      )
    );
  }
  get transient() {
    if (this.overflow || /quota|billing|invalid.api.key|authentication|certificate/i.test(this.message)) return false;
    if (this.status) return [408, 409, 429].includes(this.status) || this.status >= 500;
    return /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|fetch failed|network error|connection (?:error|lost|reset|closed)|socket hang up|stream (?:ended|interrupted)|rate limit|overloaded|timed out/i.test(
      this.message,
    );
  }
}

export class CostLimitError extends Error {}
export class ContextLimitError extends Error {}

export function replyText(reply: Reply) {
  return reply.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

/** One transport and retry budget shared by the foreground loop and isolated summary calls. */
export class ModelCalls {
  readonly config: z.output<typeof settings>;
  private waited = 0;
  constructor(
    readonly options: FreehandOptions,
    readonly transcript: Transcript,
    readonly signal: AbortSignal,
  ) {
    this.config = settings.parse(options);
  }

  checkBudget() {
    this.signal.throwIfAborted();
    if (this.config.maxCostUsd !== undefined && !this.transcript.state.meter.costKnown)
      throw new CostLimitError('Freehand cannot enforce a session cost limit with missing usage prices.');
    if (this.config.maxCostUsd !== undefined && this.transcript.state.meter.costUsd >= this.config.maxCostUsd)
      throw new CostLimitError('Freehand reached the configured session cost limit.');
  }

  async wait(reason: RetryReason, attempt: number, discardText: boolean, after?: number) {
    const ms = after ?? Math.min(60000, this.config.retryDelayMs * 2 ** (attempt - 1));
    if (ms > 2_147_483_647 || this.waited + ms > (this.config.retryBudgetMs ?? Infinity)) return false;
    this.waited += ms;
    this.options.onEvent?.({ type: 'retry', reason, attempt, delayMs: ms, discardText });
    await delay(ms, undefined, { signal: this.signal });
    return true;
  }

  elapsed() {
    const { meter, startedAt } = this.transcript.state;
    meter.elapsedMs = Math.max(meter.elapsedMs, Date.now() - (startedAt ?? Date.now()));
  }

  private account(u: z.infer<typeof usage>, summary: boolean, completed: boolean) {
    const { meter } = this.transcript.state;
    const input = u.input + u.cacheRead + u.cacheWrite;
    meter.modelCalls++;
    if (!summary && completed) {
      meter.turn++;
      meter.context = input;
    }
    meter.input += input;
    meter.cached += u.cacheRead;
    meter.cacheWrite += u.cacheWrite;
    meter.output += u.output;
    const rates = this.config.pricingPerToken;
    const cost = rates
      ? u.input * rates.input +
        u.output * rates.output +
        u.cacheRead * (rates.cacheRead ?? rates.input) +
        u.cacheWrite * (rates.cacheWrite ?? rates.input)
      : u.cost.total;
    if (
      !rates &&
      !cost &&
      u.totalTokens &&
      !Object.values(this.options.model.cost ?? {}).some((price) => typeof price === 'number' && price > 0)
    )
      meter.costKnown = false;
    meter.costUsd = Math.round((meter.costUsd + cost) * 1e9) / 1e9;
    this.elapsed();
  }

  async request(systemPrompt: string, messages: Item[], summaryTokens?: number): Promise<Reply> {
    const { runtime, model, onEvent } = this.options;
    const summary = summaryTokens !== undefined;
    const retries = { request: 0, stream: 0 };
    for (;;) {
      this.checkBudget();
      let status: number | undefined;
      let after: number | undefined;
      let streaming = false;
      let emitted = false;
      let result: Reply | undefined;
      let failure: ModelFailure | undefined;
      let partialUsage: z.infer<typeof usage> | undefined;
      try {
        const stream = runtime.streamSimple(
          model,
          {
            systemPrompt,
            messages: [...messages],
            tools: summary ? [] : [bashTool, ...(this.options.extended?.tools ?? [])],
          },
          {
            signal: this.signal,
            maxRetries: 0,
            ...(summary ? { maxTokens: summaryTokens } : {}),
            onResponse(response) {
              status = response.status;
              const retry = response.headers['retry-after'] ?? response.headers['Retry-After'];
              if (retry) {
                const ms = /^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
                if (Number.isFinite(ms)) after = Math.max(0, Math.ceil(ms));
              }
            },
          },
        );
        for await (const event of stream) {
          if (event.type === 'error') {
            const parsed = usage.safeParse(event.error.usage);
            if (parsed.success) partialUsage = parsed.data;
            failure = new ModelFailure(event.error.errorMessage ?? 'Model request failed.', status, after);
            break;
          }
          if (event.type === 'done') {
            if (event.reason === 'deferred') throw new Error('Deferred model responses are unsupported.');
            result = assistant(event.message);
            if (event.message.rawStopReason === 'refusal') failure = new ModelFailure('The model refused the request.');
            break;
          }
          this.signal.throwIfAborted();
          if (event.type !== 'start') streaming = true;
          if (!summary && event.type === 'text_delta') {
            emitted = true;
            onEvent?.({ type: 'text', delta: event.delta });
          }
        }
      } catch (error) {
        this.signal.throwIfAborted();
        const code = (error as { status?: number })?.status;
        failure = new ModelFailure(error instanceof Error ? error.message : String(error), code ?? status, after);
      }
      const reported = result?.usage ?? partialUsage;
      if (reported) {
        this.account(reported, summary, !!result);
        if (result && !summary && !failure) {
          delete this.transcript.state.fallback;
          this.transcript.state.measuredPrefix = messages.length;
        }
        // Usage must survive rejection of the response, even when no command may run.
        await this.transcript.checkpoint();
        if (summary || failure) onEvent?.({ type: 'meter', meter: { ...this.transcript.state.meter } });
      }
      this.signal.throwIfAborted();
      if (result && !failure) return result;
      failure ??= new ModelFailure('Model stream ended without a final message.', status, after);
      const reason = streaming ? 'stream' : 'request';
      const max = streaming ? this.config.streamMaxRetries : this.config.requestMaxRetries;
      if (
        !failure.transient ||
        retries[reason] >= max ||
        !(await this.wait(reason, ++retries[reason], emitted, failure.retryAfterMs))
      )
        throw failure;
    }
  }
}
