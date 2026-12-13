import { AbstractAgent } from '@ag-ui/client';
import { type AgentCapabilities, type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { Observable } from 'rxjs';
import { isTerminal } from '@pi-kit/pi-adapter';

interface LocalSessions {
  run(
    input: RunAgentInput,
    send: (event: BaseEvent) => void,
    beforePrompt: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<void>;
  stop?(id: string): Promise<void>;
}

export class LocalAgent extends AbstractAgent {
  private active?: { threadId: string; controller: AbortController };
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
      humanInTheLoop: { supported: true, approvals: !!this.sessions.stop, interrupts: !!this.sessions.stop },
    };
  }

  override abortRun(): void {
    void this.stop();
  }

  async stop(): Promise<void> {
    const active = this.active;
    if (!active) return;
    active.controller.abort();
    await this.sessions.stop?.(active.threadId);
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
          this.active = undefined;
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
