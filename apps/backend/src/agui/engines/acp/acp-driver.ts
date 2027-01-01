import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk/experimental/v2';
import type { HarnessOption } from '@pi-kit/protocol';
import { launch, ownProcess, info, setupTimeout, closeProcess, type AcpProvider } from './acp-process';
import { options } from './acp-options';
import { connectV1 } from './acp-v1';

export interface AcpCallbacks {
  update(id: string, update: acp.SessionUpdate): void;
  permission(
    request: acp.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> | acp.RequestPermissionResponse;
  disconnected(): void;
  turn(completion: Promise<string>): void;
}

export type NativeWork = { kind: 'tool_call' | 'terminal'; id: string };
export interface AcpDriver {
  readonly version: 1 | 2;
  readonly options: HarnessOption[];
  readonly busy: boolean;
  open(cwd: string, existing: string | null): Promise<string>;
  configure(id: string, configId: string, value: string): Promise<void>;
  /**
   * `inserted` runs once the agent has the prompt. V1 cannot acknowledge one, so there it runs as the request leaves.
   * The turn only ends after the promise `inserted` may return, and fails if that promise rejects.
   */
  prompt(id: string, text: string, inserted: () => void | Promise<void>): Promise<string>;
  cancel(id: string, work?: NativeWork): Promise<void>;
  close(): void;
}

/** A prompt acknowledges insertion. Only a subsequent active-to-idle transition ends our foreground work. */
class Foreground {
  private active = false;
  private prompted = false;
  private pending?: { resolve: (value: string) => void; reject: (error: Error) => void };
  constructor(private readonly onTurn: AcpCallbacks['turn']) {}

  get busy() {
    return this.active || !!this.pending;
  }
  state(update: acp.StateUpdate) {
    if (update.state === 'running' || update.state === 'requires_action') {
      // Ignore session restoration. After a prompt, the agent can wake up without another request.
      if (this.prompted && !this.active && !this.pending) this.onTurn(this.waitForIdle());
      this.active = true;
    }
    if (!acp.StateUpdate.isIdle(update) || !this.active) return;
    this.active = false;
    if (acp.IdleStateUpdate.isError(update))
      this.pending?.reject(new Error(update.error?.message ?? 'The agent failed.'));
    else this.pending?.resolve(update.stopReason ?? 'end_turn');
    this.pending = undefined;
  }
  private waitForIdle() {
    return new Promise<string>((resolve, reject) => {
      this.pending = { resolve, reject };
    });
  }
  async prompt(send: () => Promise<acp.PromptResponse>, inserted: () => void | Promise<void>) {
    if (this.busy) throw new Error('The session is still active.');
    this.prompted = true;
    const completion = this.waitForIdle();
    const pending = this.pending;
    try {
      const [, reason] = await Promise.all([send().then(inserted), completion]);
      return reason;
    } finally {
      if (this.pending === pending) this.pending = undefined;
    }
  }
  disconnect() {
    this.pending?.reject(new Error('The agent disconnected during a turn.'));
  }
}

/** Bind one SDK client per process. The v2 SDK rejects legacy responses before exposing them to the caller. */
export async function connectAcp(
  provider: AcpProvider,
  cwd: string,
  callbacks: AcpCallbacks,
  signal: AbortSignal,
): Promise<AcpDriver> {
  const child = launch(provider, cwd);
  const stream = acp.ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );
  let legacy = false;
  let initializing = true;
  const foreground = new Foreground(callbacks.turn);
  let root: string | undefined;
  let config: HarnessOption[] = [];
  const connection = acp
    .client()
    .onNotification('session/update', ({ params: { sessionId, update } }) => {
      if (sessionId === root) {
        if (acp.SessionUpdate.isStateUpdate(update)) foreground.state(update);
        if (acp.SessionUpdate.isConfigOptionUpdate(update)) config = options(update.configOptions);
      }
      callbacks.update(sessionId, update);
    })
    .onRequest('session/request_permission', ({ params, signal }) => callbacks.permission(params, signal))
    .connect({
      ...stream,
      readable: stream.readable.pipeThrough(
        new TransformStream<acp.AnyMessage, acp.AnyMessage>({
          transform(message, controller) {
            if (initializing && 'result' in message) {
              const result = message.result;
              legacy =
                !!result && typeof result === 'object' && 'protocolVersion' in result && result.protocolVersion === 1;
            }
            controller.enqueue(message);
          },
        }),
      ),
    });
  const { agent } = connection;
  const close = ownProcess(child, connection, signal);
  try {
    await agent.request(
      'initialize',
      { protocolVersion: acp.PROTOCOL_VERSION, info, capabilities: {} },
      setupTimeout(),
    );
  } catch (error) {
    close();
    signal.throwIfAborted();
    // Reconnect only on version negotiation, so the v1 peer sees clientCapabilities.subagents.
    if (!legacy && !(error instanceof acp.RequestError && (error.code === -32022 || error.code === -32602)))
      throw error;
    return connectV1(provider, cwd, callbacks, signal);
  }
  initializing = false;
  void connection.closed.then(() => {
    foreground.disconnect();
    callbacks.disconnected();
  });
  return {
    version: 2,
    get options() {
      return config;
    },
    get busy() {
      return foreground.busy || connection.signal.aborted;
    },
    async open(cwd, existing) {
      root = existing ?? undefined;
      const result = existing
        ? await agent.request('session/resume', { cwd, sessionId: existing }, setupTimeout())
        : await agent.request('session/new', { cwd }, setupTimeout());
      root = existing ?? ('sessionId' in result ? String(result.sessionId) : undefined);
      if (!root) throw new Error('The agent returned no session ID.');
      config = options(result.configOptions);
      callbacks.update(root, {
        sessionUpdate: 'available_commands_update',
        availableCommands: result.availableCommands ?? [],
      });
      return root;
    },
    async configure(sessionId, configId, value) {
      const result = await agent.request(
        'session/set_config_option',
        { sessionId, configId, type: 'id', value },
        setupTimeout(),
      );
      config = options(result.configOptions);
    },
    prompt: (sessionId, text, inserted) =>
      foreground.prompt(
        () =>
          agent.request('session/prompt', {
            sessionId,
            prompt: [{ type: 'text', text }],
            idempotencyKey: randomUUID(),
          }),
        inserted,
      ),
    async cancel(sessionId, work) {
      if (work?.kind === 'tool_call') await agent.request('tool_call/cancel', { sessionId, toolCallId: work.id });
      else if (work?.kind === 'terminal') await agent.request('terminal/cancel', { sessionId, terminalId: work.id });
      else await agent.notify('session/cancel', { sessionId });
    },
    close: () =>
      closeProcess(
        close,
        root && !connection.signal.aborted ? agent.request('session/close', { sessionId: root }) : undefined,
      ),
  };
}
