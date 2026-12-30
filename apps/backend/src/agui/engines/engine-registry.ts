import { ConflictException } from '@nestjs/common';
import type { Observable } from 'rxjs';
import type { AbstractAgent, BaseEvent, RunAgentInput } from '@ag-ui/client';
import { type BranchIntent, threadEnginePresets, type ThreadHarness } from '@pi-kit/protocol';
import type { ThreadEngineState, ThreadStatusService } from '../../threads/thread-status.service';
import type { PiSessionService } from '../../pi/pi-session.service';

export type ResolvedCut = Readonly<BranchIntent & { threadId: string }>;
export type NativeBranch = { readonly kind: 'native'; readonly targetId: string };
export type PortableBranch = {
  readonly kind: 'portable';
  readonly history: readonly { role: 'user' | 'assistant'; text: string }[];
  readonly committed: Promise<void>;
};

export interface EngineContext {
  /** Event providers signal acceptance with RUN_STARTED carrying the one submitted user message.
   * The agent may already work on it. Wait for committed before exposing output or replacing the
   * old session, and discard the new one if committed rejects. A bare start means no acceptance.
   * Refusal, cancellation before publication and failed writes reject committed. */
  branch?: PortableBranch | (NativeBranch & { readonly target: ResolvedCut; readonly committed?: Promise<void> });
  input: RunAgentInput;
  agent: AbstractAgent;
  beforePrompt: (threadId: string) => Promise<boolean>;
}

export interface EngineRun {
  agent: AbstractAgent;
  stop(): Promise<void>;
}

// A native agent can start a new turn on its own when a background task reports back.
// Its events must be replayable while the previous run finishes writing to the log.
export interface EngineTurn {
  threadId: string;
  runId: string;
  events: Observable<BaseEvent>;
  current(): boolean;
  stop(): Promise<void>;
}

/** What the thread status reads of an engine, and what only the runner needs. */
export interface EngineState extends ThreadEngineState {
  /** Event-backed engines retain ownership of a detached approval across streams. */
  suspendedRunId?: string;
  hasBackgroundWork?: boolean;
}

export interface EngineProvider {
  readonly kind: ThreadHarness['kind'];
  /** Available even when the thread has no live process or admitted run. */
  readonly historySource: 'pi-session' | 'events';
  /** Engines may handle the exact cut themselves. The default starts a fresh session. */
  nativeBranch?(target: ResolvedCut): NativeBranch | undefined;
  /** Bind prepare to a live session before asynchronous routing can lose it. */
  captureSession?(threadId: string): EngineProvider['prepare'] | undefined;
  /** Validate admission and bind the target without starting work before the run lock. */
  prepare(context: EngineContext): EngineRun;
  onTurn?(listener: (turn: EngineTurn) => void): () => void;
  state(threadId: string): EngineState;
  /** Cancel a suspended prompt even after its original response stream closed. */
  stop(threadId: string): Promise<void>;
  assertHost?(): void;
  release?(threadId: string): void;
  close?(): void | Promise<void>;
}

/** Pi uses the runtime's existing agent and native session file, including its steering and relay paths. */
export class PiKitEngine implements EngineProvider {
  readonly kind = 'pi';
  readonly historySource = 'pi-session';
  constructor(private readonly sessions: PiSessionService) {}

  nativeBranch(intent: ResolvedCut): NativeBranch {
    // Pi moves to the parent of a user entry before replacing that turn.
    if (intent.cut !== 'before') throw new ConflictException('Use Pi tree navigation to continue after a turn.');
    return { kind: 'native', targetId: intent.turnId };
  }

  prepare({ agent, input, branch }: EngineContext): EngineRun {
    if (branch) {
      if (branch.kind !== 'native') throw new Error('Pi requires a native branch target.');
      input.forwardedProps = { ...(input.forwardedProps as object), piKitBranchFrom: branch.targetId };
    }
    return { agent, stop: () => this.stop(input.threadId) };
  }

  state(id: string): EngineState {
    return { dialogs: this.sessions.pendingDialogs(id) };
  }

  stop(id: string): Promise<void> {
    return this.sessions.abort(id);
  }
}

/** Constructed once by the host. A stored engine kind can only resolve to an explicitly registered provider. */
export class EngineRegistry {
  private readonly providers = new Map<ThreadHarness['kind'], EngineProvider>();

  constructor(providers: readonly EngineProvider[]) {
    for (const provider of providers) {
      if (this.providers.has(provider.kind)) throw new Error(`Duplicate thread engine: ${provider.kind}`);
      this.providers.set(provider.kind, provider);
    }
    if (!this.providers.has('pi')) throw new Error('The default pi-kit engine is required.');
  }

  resolve(harness?: ThreadHarness): EngineProvider {
    const provider = this.providers.get(harness?.kind ?? 'pi');
    if (!provider) throw new Error('Thread engine is unavailable.');
    return provider;
  }

  /** The stored engine kind is unknown until after the first thread lookup. */
  captureSessions(id: string) {
    const captured = new Map<EngineProvider, EngineProvider['prepare']>();
    for (const provider of this.providers.values()) {
      const prepare = provider.captureSession?.(id);
      if (prepare) captured.set(provider, prepare);
    }
    return captured;
  }

  onTurn(listener: (turn: EngineTurn) => void): () => void {
    const subscriptions = [...this.providers.values()].map((provider) => provider.onTurn?.(listener));
    return () => subscriptions.forEach((unsubscribe) => unsubscribe?.());
  }

  isRunning(id: string): boolean {
    for (const engine of this.providers.values()) if (engine.state(id).running) return true;
    return false;
  }

  hasBackgroundWork(id: string): boolean {
    for (const engine of this.providers.values()) if (engine.state(id).hasBackgroundWork) return true;
    return false;
  }

  hasLivePrompt(id: string): boolean {
    for (const engine of this.providers.values()) {
      const state = engine.state(id);
      if (state.running || state.dialogs.length || state.suspendedRunId) return true;
    }
    return false;
  }

  release(id: string): void {
    for (const engine of this.providers.values()) engine.release?.(id);
  }

  async close(): Promise<void> {
    await Promise.all([...this.providers.values()].map(async (engine) => engine.close?.()));
  }
}

/** Fail at host startup if the picker advertises a kind with no implementation. */
export function createEngineRegistry(
  status: Pick<ThreadStatusService, 'setEngineState'>,
  pi: PiSessionService,
  ...local: EngineProvider[]
): EngineRegistry {
  const engines = new EngineRegistry([new PiKitEngine(pi), ...local]);
  for (const { harness } of threadEnginePresets) engines.resolve(harness);
  status.setEngineState(({ id, harness }) => engines.resolve(harness).state(id));
  return engines;
}
