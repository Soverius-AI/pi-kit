import { AbstractAgent } from '@ag-ui/client';
import { type AgentCapabilities, type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { Observable } from 'rxjs';
import { isInterrupt, isTerminal } from '@pi-kit/pi-adapter';
import { isProxiedMcpRun } from '@pi-kit/protocol';
import type { EngineContext, EngineRun } from './engine-registry';
import { isFollowRun, streamingBehavior } from '../run-input';

interface LocalSessions {
  assertRunAllowed(input: RunAgentInput): void;
  run(
    input: RunAgentInput,
    send: (event: BaseEvent) => void,
    beforePrompt: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<void>;
  stop(id: string): Promise<void>;
}

export function prepareLocalRun(sessions: LocalSessions, { input, beforePrompt }: EngineContext): EngineRun {
  sessions.assertRunAllowed(input);
  if (isFollowRun(input.forwardedProps) || streamingBehavior(input) || isProxiedMcpRun(input.forwardedProps))
    throw new Error('This agent does not support Pi steering or MCP relays.');
  const agent = new LocalAgent(sessions, beforePrompt);
  return { agent, history: 'events', stop: () => agent.stop() };
}

export class LocalAgent extends AbstractAgent {
  private active?: { threadId: string; controller: AbortController; stopping?: Promise<void> };
  constructor(
    private readonly sessions: LocalSessions,
    private readonly ready: (id: string) => Promise<boolean>,
  ) {
    super({ agentId: 'pi', description: 'Local thread agent' });
  }

  override clone(): LocalAgent {
    return new LocalAgent(this.sessions, this.ready);
  }

  override async getCapabilities(): Promise<AgentCapabilities> {
    return {
      identity: { name: 'Local thread agent', type: 'coding-agent' },
      transport: { streaming: true, resumable: true },
      tools: { supported: true, clientProvided: false },
      humanInTheLoop: { supported: true, approvals: true, interrupts: true },
    };
  }

  override abortRun(): void {
    void this.stop();
  }

  async stop(): Promise<void> {
    const active = this.active;
    if (!active) return;
    if (!active.stopping) {
      active.controller.abort();
      active.stopping = this.sessions.stop(active.threadId);
    }
    await active.stopping;
  }

  override run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable((observer) => {
      const { threadId, runId } = input;
      const controller = new AbortController();
      this.active = { threadId, controller };
      let started = false;
      const send = (event: BaseEvent) => {
        // A rejected or cancelled preflight still has an AG-UI lifecycle, without a user message.
        const terminal = isTerminal(event);
        if (!started && terminal) observer.next({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
        started = true;
        observer.next(event);
        if (terminal) {
          // The runner still owns this stream until its interrupt is durable. Stop can
          // arrive in that interval and must also cancel the underlying prompt.
          if (!isInterrupt(event)) this.active = undefined;
          observer.complete();
        }
      };
      const aborted = () =>
        send({ type: EventType.RUN_FINISHED, threadId, runId, result: { aborted: true } } as BaseEvent);
      // Release a cancelled draft even when the snapshot or trust check is still pending.
      controller.signal.addEventListener(
        'abort',
        () => {
          if (!started) aborted();
        },
        { once: true },
      );
      const ready = async () => {
        if (observer.closed) return false;
        if (await this.ready(threadId)) return !observer.closed;
        if (!observer.closed) aborted();
        return false;
      };
      void this.sessions.run(input, send, ready, controller.signal).catch((error: unknown) => {
        if (observer.closed) return;
        if (controller.signal.aborted) return aborted();
        send({
          type: EventType.RUN_ERROR,
          message: error instanceof Error ? error.message : 'Local agent failed.',
        } as BaseEvent);
      });
    });
  }
}
