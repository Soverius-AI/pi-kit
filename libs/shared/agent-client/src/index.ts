import {
  type AbstractAgent,
  type Message,
  type AgentStateMutation,
  type AgentSubscriber,
  type BaseEvent,
  EventType,
  type RunAgentInput,
  type RunAgentParameters,
  runHttpRequest,
  transformHttpEventStream,
} from '@ag-ui/client';
import { ProxiedCopilotRuntimeAgent } from '@copilotkit/core';
import { problemText } from '@pi-kit/api/transport';
import {
  createSseParser,
  promptOutcome,
  type PromptRunEvent,
  REPLAY_CHECKPOINT_EVENT,
  REPLAY_CURSOR_HEADER,
  REPLAY_CURSOR_METADATA,
  REPLAY_RESET_EVENT,
  THREAD_HYDRATION_HEADER,
  THREAD_HYDRATION_EVENT,
  ThreadHydrationSchema,
  type ThreadHydration,
} from '@pi-kit/protocol';
import {
  Observable,
  EMPTY,
  defer,
  catchError,
  repeat,
  endWith,
  tap,
  timer,
  asyncScheduler,
  concat,
  concatMap,
  from,
  of,
  scheduled,
} from 'rxjs';

export const RUNTIME_PATH = '/api/copilotkit';

// A disconnect before a receipt is distinct from a refusal. Retrying may duplicate the prompt.
export interface Delivery {
  outcome: 'accepted' | 'refused' | 'unknown';
  reason?: string;
}

export function observePrompt(
  agent: AbstractAgent,
  messageId: string,
  current: () => boolean,
  onAccepted?: () => void,
) {
  const delivery: Delivery = { outcome: 'unknown' };
  // The first answer counts: a failure after the host took the message is not a refusal.
  const settle = (outcome: 'accepted' | 'refused', reason?: string): void => {
    if (delivery.outcome !== 'unknown') return;
    Object.assign(delivery, { outcome, reason });
    if (outcome === 'accepted') onAccepted?.();
  };
  let awaitingEnd = false;
  const admission = agent.subscribe({
    // The typed handlers get no metadata, and the store consumes the snapshot, so read the raw events.
    onEvent: ({ event }) => {
      const ended = event.type === EventType.RUN_ERROR || event.type === EventType.RUN_FINISHED;
      if (event.type === EventType.RUN_STARTED) awaitingEnd = true;
      else if (ended) awaitingEnd = false;
      // Leaving the thread or an abort ends the run here, not on the host. That end says nothing about the message.
      if (ended && (!current() || event['code'] === 'abort')) return;
      const outcome = promptOutcome(event, messageId);
      if (outcome) settle(outcome, outcome === 'refused' ? (event['message'] as string | undefined) : undefined);
    },
    onRunFailed: ({ error }) => {
      const { status = 0 } = error as Error & { status?: number };
      if (status >= 400 && status < 500) settle('refused', error.message);
    },
  });
  return {
    delivery,
    settle,
    get awaitingEnd() {
      return awaitingEnd;
    },
    unsubscribe: () => admission.unsubscribe(),
  };
}

// A late steer can start a durable run. Rejoin it on the visible agent and stop reading here at the receipt.
export async function sendQueued(
  post: (path: string, init: RequestInit) => Promise<Response>,
  agentId: string,
  threadId: string,
  message: Message,
  forwardedProps: unknown,
  announce: (run: string) => void,
): Promise<Delivery> {
  const controller = new AbortController();
  try {
    const response = await post(RUNTIME_PATH + '/agent/' + agentId + '/run', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        threadId,
        runId: crypto.randomUUID(),
        state: {},
        tools: [],
        context: [],
        messages: [message],
        forwardedProps,
      }),
    });
    if (!response.ok) {
      const reason = problemText(await response.json().catch(() => undefined), response);
      return { outcome: response.status < 500 ? 'refused' : 'unknown', reason };
    }
    let delivery: Delivery = { outcome: 'unknown' };
    if (!response.body) return delivery;
    const parser = createSseParser(({ data }) => {
      if (delivery.outcome !== 'unknown' || !data || data === '[DONE]') return;
      const event = JSON.parse(data) as PromptRunEvent & { message?: string; runId?: string };
      if (
        event.type === EventType.RUN_STARTED &&
        event.runId &&
        typeof event.metadata?.[REPLAY_CURSOR_METADATA] === 'string'
      ) {
        announce(event.runId);
      }
      const outcome = promptOutcome(event, message.id);
      if (outcome) delivery = { outcome, reason: outcome === 'refused' ? event.message : undefined };
    });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      while (delivery.outcome === 'unknown') {
        const { value, done } = await reader.read();
        if (done) {
          parser.end();
          break;
        }
        parser.push(value);
      }
      return delivery;
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  } catch (error) {
    return { outcome: 'unknown', reason: error instanceof Error ? error.message : String(error) };
  } finally {
    controller.abort();
  }
}

export function threadAgent(url: string, headers: Record<string, string>, agentId = 'pi') {
  return new ThreadReplayAgent({
    runtimeUrl: url + RUNTIME_PATH,
    agentId,
    headers,
    transport: 'rest',
    runtimeMode: 'sse',
  });
}

export interface ThreadCheckpoint {
  cursor: string;
  messages: Message[];
  state: unknown;
  interrupts: AbstractAgent['pendingInterrupts'];
}

export const THREAD_CACHE_IDLE_MS = 15 * 60_000;
const replaySizes = new WeakMap<object, number>();
// Bound inactive transcripts on navigation, never serialize history in the streaming hot path.
export function retainReplays<T extends ThreadCheckpoint & { visitedAt: number }>(
  entries: Record<string, T>,
  active: string | undefined,
  now = Date.now(),
  pressure = false,
  limit = 64,
) {
  let remaining = 16 * 1024 * 1024;
  return Object.fromEntries(
    Object.entries(entries)
      .sort((a, b) => b[1].visitedAt - a[1].visitedAt)
      .filter(([id, item]) => {
        if (id === active) return true;
        if (pressure || now - item.visitedAt >= THREAD_CACHE_IDLE_MS || limit <= 0) return false;
        let size = replaySizes.get(item);
        if (size === undefined) {
          try {
            size = JSON.stringify(item).length;
          } catch {
            return false;
          }
          replaySizes.set(item, size);
        }
        if (size > remaining) return false;
        remaining -= size;
        limit--;
        return true;
      }),
  );
}

export interface ThreadReplayCachePort {
  get(id: string): ThreadCheckpoint | undefined;
  record(id: string, value: ThreadCheckpoint): void;
  forget(id: string): void;
  ready?(id: string): void;
  prepare?(id: string, messages: readonly Message[]): Promise<void>;
}

/** Keeps CopilotKit's run/interrupt lifecycle; clients can resume history from an optional checkpoint cache. */
export class ThreadReplayAgent extends ProxiedCopilotRuntimeAgent {
  cache?: ThreadReplayCachePort;
  private applyEpoch = 0;

  override async connectAgent(parameters?: RunAgentParameters, subscriber?: AgentSubscriber) {
    // Core clears its agent on a thread switch. Restore once before its reducer starts; never replay the cached history.
    const cached = this.cache?.get(this.threadId);
    if (cached) {
      this.setMessages(cached.messages);
      this.setState(cached.state);
      this.pendingInterrupts = structuredClone(cached.interrupts);
    }
    return super.connectAgent(parameters, subscriber);
  }

  override connect(input: RunAgentInput): Observable<BaseEvent> {
    const cached = this.cache?.get(input.threadId);
    // The server owns the history. Sending the cached transcript back would add latency and grow the request forever.
    const init = this.requestInit({ ...input, messages: [], state: {} });
    const headers = new Headers(init.headers);
    headers.set(THREAD_HYDRATION_HEADER, '1');
    if (cached) headers.set(REPLAY_CURSOR_HEADER, cached.cursor);
    return transformHttpEventStream(
      runHttpRequest(() => this.fetch(`${this.runtimeUrl}/agent/${this.agentId}/connect`, { ...init, headers })),
    ).pipe(
      concatMap((event) => {
        if (event.type === EventType.CUSTOM && (event as { name?: string }).name === THREAD_HYDRATION_EVENT) {
          const snapshot = (event as unknown as { value: ThreadHydration<Message> }).value;
          ThreadHydrationSchema.parse(snapshot);
          if (!this.cache?.prepare) return of(event);
          return from(this.cache.prepare(input.threadId, snapshot.messages).then(() => event));
        }
        // Angular's interrupt controller learns pending decisions from a terminal event. An unchanged delta has no
        // such event, so restore this small piece of control state from the cache when the server accepts its cursor.
        if (
          event.type === EventType.CUSTOM &&
          (event as { name?: string }).name === REPLAY_RESET_EVENT &&
          (event as unknown as { value?: { reset?: boolean } }).value?.reset === false &&
          cached?.interrupts.length
        ) {
          return of(
            {
              type: EventType.RUN_FINISHED,
              threadId: input.threadId,
              runId: input.runId,
              outcome: { type: 'interrupt', interrupts: cached.interrupts },
            } as BaseEvent,
            event,
          );
        }
        return of(event);
      }),
    );
  }

  protected override apply(
    input: RunAgentInput,
    events: Observable<BaseEvent>,
    subscribers: AgentSubscriber[],
  ): Observable<AgentStateMutation> {
    const epoch = ++this.applyEpoch;
    let liveHydration = false;
    const checkpoints = events.pipe(
      concatMap((event) => {
        const cursor = event.metadata?.[REPLAY_CURSOR_METADATA];
        // Insert after protocol validation and before the serial reducer. Checkpoints observe fully applied messages, not queued events.
        if (!this.cache || typeof cursor !== 'string') return of(event);
        const checkpoint = { type: EventType.CUSTOM, name: REPLAY_CHECKPOINT_EVENT, value: cursor } as BaseEvent;
        // Let the snapshot's first render settle before bookkeeping/terminal lifecycle work. This is one
        // boundary per hydration, not a delayed replay of its historical events; live deltas stay ordered.
        return event.type === EventType.CUSTOM && (event as { name?: string }).name === THREAD_HYDRATION_EVENT
          ? concat(of(event), scheduled([checkpoint], asyncScheduler))
          : of(event, checkpoint);
      }),
    );
    return super.apply(input, checkpoints, [
      ...subscribers,
      {
        onCustomEvent: ({ event }) => {
          if (this.threadId !== input.threadId || epoch !== this.applyEpoch) return undefined;
          if (event.name === THREAD_HYDRATION_EVENT) {
            const snapshot = event.value as ThreadHydration<Message>;
            liveHydration = snapshot.running === true;
            this.pendingInterrupts = [];
            // One mutation installs the state. Historical tool/text chunks never enter the UI reducer.
            return { messages: snapshot.messages, state: snapshot.state, stopPropagation: true };
          }
          if (event.name === REPLAY_RESET_EVENT && (event.value as { reset?: boolean })?.reset) {
            this.cache?.forget(input.threadId);
            this.pendingInterrupts = [];
            // A raw replay of a running thread (a background agent's transcript) has no hydration snapshot: it is ready at
            // its first checkpoint, and the live feed follows the stored events.
            if ((event.value as { running?: boolean }).running === true) liveHydration = true;
            return { messages: [], state: {}, stopPropagation: true };
          }
          if (event.name === REPLAY_CHECKPOINT_EVENT && typeof event.value === 'string') {
            this.cache?.record(input.threadId, {
              cursor: event.value,
              messages: this.messages.slice(),
              state: this.state,
              interrupts: structuredClone(this.pendingInterrupts),
            });
            if (liveHydration) {
              liveHydration = false;
              this.cache?.ready?.(input.threadId);
            }
            return { stopPropagation: true };
          }
          return undefined;
        },
      },
    ]);
  }
}

/** Shared transport signal for an ended or refused long-lived connection. */
export type Dropped = { type: 'dropped' };

/** Reopens an event transport until unsubscribed; RxJS owns retry scheduling and its cancellation. */
export function reconnectingEvents<T>(
  connect: (signal: AbortSignal, onEvent: (event: T) => void) => Promise<void>,
  retryMs: readonly [number, ...number[]],
  resetOnEvent: boolean,
): Observable<T | Dropped> {
  return defer(() => {
    let attempt = 0;
    return new Observable<T>((subscriber) => {
      const abort = new AbortController();
      void connect(abort.signal, (event) => subscriber.next(event)).then(
        () => subscriber.complete(),
        (error) => subscriber.error(error),
      );
      return () => abort.abort();
    }).pipe(
      tap(() => {
        if (resetOnEvent) attempt = 0;
      }),
      catchError(() => EMPTY),
      endWith<T | Dropped>({ type: 'dropped' }),
      repeat({ delay: () => timer(retryMs[Math.min(attempt++, retryMs.length - 1)]) }),
    );
  });
}

export const STATUS_RETRY_MS = [1000, 2000, 5000, 10000] as const;

/** A status announcement is a hint, not proof the transcript has caught up.
 * Keep the newest unseen run until the client can join it. A fresh snapshot covers earlier runs. */
export class RunRejoin {
  private completed?: string;
  reset(lastRunId?: string) {
    this.completed = lastRunId;
    this.pending = undefined;
    this.seen.clear();
  }
  observe(state: { run?: string | null; lastRunId?: string; activity?: string }, cutOff = false) {
    const run = state.run ?? state.lastRunId;
    if (!run || (!state.run && state.lastRunId === this.completed)) return false;
    this.completed = state.lastRunId;
    // A seen run can still be missing its end when our stream broke before the host stopped or paused.
    if (cutOff && state.activity !== 'running') this.pending = run;
    else this.announce(run);
    return true;
  }
  private readonly seen = new Set<string>();
  private pending?: string;
  started(run: string) {
    this.seen.add(run);
    if (this.seen.size > 50) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    if (this.pending === run) this.pending = undefined;
  }
  announce(run: string) {
    if (!this.seen.has(run)) this.pending = run;
  }
  take() {
    const run = this.pending;
    this.pending = undefined;
    return run;
  }
}

export * from './commands';
