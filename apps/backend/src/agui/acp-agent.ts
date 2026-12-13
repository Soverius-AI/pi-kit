import { AbstractAgent } from '@ag-ui/client';
import { type AgentCapabilities, type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { acpProvider } from '@pi-kit/protocol';
import { isTerminal } from '@pi-kit/pi-adapter';
import { Observable } from 'rxjs';
import { z } from 'zod';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { ThreadsRepository } from '../db/threads.repository';
import { PiSessionService } from '../pi/pi-session.service';
import { RunPolicyScope } from '../pi/run-policy';
import { TrustService } from '../pi/trust.service';
import { ThreadStatusService } from '../threads/thread-status.service';
import { ThreadsService } from '../threads/threads.service';
import { AcpSession } from './acp-session';
import { newestUserMessage, withInput } from './pi-agent';

const settings = z.object({ harnessOptions: z.record(z.string(), z.string()).optional() });

/** Process ownership outlives each CopilotKit request, including a run suspended for approval. */
@Injectable()
export class AcpSessions {
  private readonly live = new Map<string, AcpSession>();
  private readonly history = new Set<string>();

  constructor(
    private readonly rows: ThreadsRepository,
    private readonly threads: ThreadsService,
    private readonly pi: PiSessionService,
    private readonly trust: TrustService,
    private readonly status: ThreadStatusService,
    @Inject(CONFIG) private readonly config: BackendConfig,
  ) {
    threads.onDeleted((id) => {
      this.live.get(id)?.close();
      this.live.delete(id);
      this.history.delete(id);
    });
    status.useAcp((id) => ({
      dialogs: this.live.get(id)?.dialogs ?? [],
      harnessOptions: this.live.get(id)?.options,
      historyOnly: this.history.has(id),
    }));
  }

  async owns(id: string): Promise<boolean> {
    if ((await this.rows.get(id))?.harness.kind !== 'acp') return false;
    RunPolicyScope.assertExternalAgentHost(this.config);
    return true;
  }

  /** Paired devices and Cloud can answer only a permission held by the live process on this host. */
  assertRunAllowed(input: RunAgentInput): void {
    if (!RunPolicyScope.relayed.getStore()) {
      RunPolicyScope.assertLocal(this.config);
      if (!input.resume?.length && this.waiting(input.threadId))
        throw new Error('Answer the pending approval before sending another prompt.');
      return;
    }
    RunPolicyScope.assertExternalAgentHost(this.config);
    if (!this.live.get(input.threadId)?.canResume(input))
      throw new ForbiddenException(
        'Only a pending approval can be answered remotely. Start new prompts on the local host.',
      );
  }

  waiting(id: string): boolean {
    return !!this.live.get(id)?.dialogs.length;
  }

  async stop(id: string): Promise<void> {
    const session = this.live.get(id);
    if (!session) return;
    await session.stop();
    await this.status.touch(id);
  }

  close(): void {
    for (const session of this.live.values()) session.close();
    this.live.clear();
  }

  async run(
    input: RunAgentInput,
    send: (event: BaseEvent) => void,
    beforePrompt: () => Promise<boolean>,
    signal: AbortSignal,
  ): Promise<void> {
    const { threadId, runId } = input;
    this.assertRunAllowed(input);
    const row = await this.threads.prepareAcpRun(threadId);
    if (row.harness.kind !== 'acp') throw new Error('This thread does not use ACP.');
    const provider = acpProvider(row.harness.agentId);
    if (!provider) throw new Error('Unsupported local agent.');
    const cwd = row.worktreePath ?? row.cwd;
    if (this.history.has(threadId)) throw new Error(`Read-only history. Start a new ${provider.name} thread.`);
    if (!(await this.trust.allowsExternalAgent(cwd)))
      throw new Error(`Trust this folder before running ${provider.name}.`);
    signal.throwIfAborted();
    // Revalidate after the asynchronous trust checks. A stop or another reply may have settled the dialog.
    this.assertRunAllowed(input);
    const pending = this.live.get(threadId);
    if (pending?.dialogs.length) {
      send({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);
      pending.resume(input, send);
      return;
    }
    RunPolicyScope.assertLocal(this.config);
    if (input.resume?.length) throw new Error('This permission is no longer pending.');
    // Cloud attaches a model policy to every run request. Only a new prompt needs model admission.
    if (await this.pi.admitRun(threadId)) throw new Error(`${provider.name} cannot enforce this run policy.`);
    let session = this.live.get(threadId);
    const text = newestUserMessage(input.messages)?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error(`${provider.name} requires a text prompt.`);
    const changes = settings.parse(input.forwardedProps ?? {}).harnessOptions ?? {};
    if (!(await beforePrompt())) return;
    signal.throwIfAborted();
    if (session && session.cwd !== cwd) throw new Error('The original worktree is no longer available.');
    if (!session) {
      const current = new AcpSession(threadId, cwd, provider, () => {
        if (this.live.get(threadId) !== current) return;
        this.live.delete(threadId);
        this.status.listChanged();
      });
      this.live.set(threadId, current);
      try {
        const sessionId = await current.open(row.acpSessionId);
        if (!row.acpSessionId) await this.rows.bindAcpSession(threadId, row.harness.agentId, sessionId);
      } catch (error) {
        current.close();
        // Cancellation leaves the saved session eligible for another restore attempt.
        signal.throwIfAborted();
        if (row.acpSessionId) {
          this.history.add(threadId);
          this.status.listChanged();
          throw new Error(`Cannot continue this ${provider.name} session. History is read-only. Start a new thread.`, {
            cause: error,
          });
        }
        throw error;
      }
      session = current;
    }
    await session.configure(changes, signal);
    if (!(await beforePrompt())) return;
    signal.throwIfAborted();
    // prompt checks availability synchronously. Only dispatched prompts belong in durable history.
    const turn = session.prompt(runId, text, send);
    send(withInput({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent, input));
    await turn;
  }
}

export class AcpAgent extends AbstractAgent {
  private active?: { threadId: string; controller: AbortController };
  constructor(
    private readonly sessions: AcpSessions,
    private readonly ready: (id: string) => Promise<boolean>,
  ) {
    super({ agentId: 'pi', description: 'Local ACP agent' });
  }

  override clone(): AcpAgent {
    return new AcpAgent(this.sessions, this.ready);
  }

  override async getCapabilities(): Promise<AgentCapabilities> {
    return {
      identity: { name: 'Local ACP agent', type: 'coding-agent' },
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
    active.controller.abort();
    await this.sessions.stop(active.threadId);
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
