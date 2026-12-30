import type { Observable } from 'rxjs';
import type { AbstractAgent, BaseEvent, RunAgentInput } from '@ag-ui/client';
import { threadEnginePresets, type ThreadHarness } from '@pi-kit/protocol';
import type { ThreadEngineState, ThreadStatusService } from '../../threads/thread-status.service';
import type { PiSessionService } from '../../pi/pi-session.service';

/** A provider is host-scoped. A binding is private to one admitted AG-UI run. */
export interface EngineContext {
  input: RunAgentInput;
  agent: AbstractAgent;
  beforePrompt: (threadId: string) => Promise<boolean>;
}

export interface EngineRun {
  agent: AbstractAgent;
  /** Event-backed agents emit their own input when the transport accepts it. */
  history: 'pi-session' | 'events';
  stop(): Promise<void>;
}

// A native agent can start a new turn on its own when a background task reports back.
// Its events must be replayable while the previous run finishes writing to the log.
export interface EngineTurn {
  threadId: string;
  runId: string;
  history: 'events';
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

  prepare({ agent, input }: EngineContext): EngineRun {
    return { agent, history: 'pi-session', stop: () => this.stop(input.threadId) };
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
