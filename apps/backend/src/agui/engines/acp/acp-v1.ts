import { Readable, Writable } from 'node:stream';
import * as v1 from '@agentclientprotocol/sdk/unstable';
import type * as acp from '@agentclientprotocol/sdk/experimental/v2';
import { createPatch } from 'diff';
import { launch, type AcpProvider, ownProcess, setupTimeout, info, closeProcess } from './acp-process';
import type { AcpCallbacks, AcpDriver } from './acp-driver';
import { legacyOptions } from './acp-options';

/** Translate legacy shapes at the boundary. The session and both transcript views consume the same updates. */
function tool(call: v1.ToolCallUpdate): acp.ToolCallUpdate {
  return {
    ...call,
    content: call.content?.map((part) => {
      if (part.type !== 'diff') return part;
      return {
        type: 'diff',
        changes: [
          part.oldText == null ? { operation: 'add', path: part.path } : { operation: 'modify', path: part.path },
        ],
        patch: { format: 'git_patch', text: createPatch(part.path, part.oldText ?? '', part.newText) },
      };
    }),
  };
}

function translate(update: v1.SessionUpdate): acp.SessionUpdate | undefined {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk':
      return { ...update, messageId: update.messageId ?? update.sessionUpdate };
    case 'tool_call':
    case 'tool_call_update':
      return { ...tool(update), sessionUpdate: 'tool_call_update' };
    case 'subagent_update': {
      const state = update.state;
      if (!state) return { ...update, state };
      switch (state.state) {
        case 'running':
          return { ...update, state: { state: 'running' } };
        case 'requires_action':
          return { ...update, state: { state: 'requires_action' } };
        case 'idle': {
          const stop = state.stopReason;
          if (stop === 'end_turn') return { ...update, state: { state: 'idle', stopReason: 'end_turn' } };
          if (stop === 'cancelled') return { ...update, state: { state: 'idle', stopReason: 'cancelled' } };
          if (stop == null) return { ...update, state: { state: 'idle' } };
          return { ...update, state: { state: 'idle', stopReason: 'error' } };
        }
        default:
          return { ...update, state: { state: 'unknown' } };
      }
    }
    case 'session_message':
    case 'session_message_chunk':
    case 'plan_update':
    case 'plan_removed':
      return update;
    case 'plan':
      return { sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'plan', entries: update.entries } };
    case 'available_commands_update':
      return {
        sessionUpdate: update.sessionUpdate,
        availableCommands: update.availableCommands.map((command) => ({
          type: 'command',
          name: command.name,
          description: command.description,
          input: command.input ? { type: 'text', hint: command.input.hint } : undefined,
        })),
      };
    default:
      return undefined;
  }
}

export async function connectV1(
  provider: AcpProvider,
  cwd: string,
  callbacks: AcpCallbacks,
  signal: AbortSignal,
): Promise<AcpDriver> {
  const child = launch(provider, cwd);
  let modes: v1.NewSessionResponse['modes'];
  let config: v1.SessionConfigOption[] = [];
  let root: string | undefined;
  let replaying = false;
  const connection = v1
    .client()
    .onNotification('session/update', ({ params: { sessionId, update } }) => {
      if (sessionId === root) {
        if (update.sessionUpdate === 'config_option_update') config = update.configOptions;
        // A new object tells `configure` that the agent reported a mode, even an unchanged one.
        if (update.sessionUpdate === 'current_mode_update' && modes)
          modes = { ...modes, currentModeId: update.currentModeId };
      }
      // A v1 load replays historical child capabilities and messages. Only current commands belong to the draft.
      if (replaying && update.sessionUpdate !== 'available_commands_update') return;
      const event = translate(update);
      if (event) callbacks.update(sessionId, event);
    })
    .onRequest('session/request_permission', async ({ params, signal }) => {
      const { outcome } = await callbacks.permission(
        {
          sessionId: params.sessionId,
          title: params.toolCall.title ?? '',
          options: params.options,
          subject: { type: 'tool_call', toolCall: tool(params.toolCall) },
        },
        signal,
      );
      return outcome.outcome === 'selected' && typeof outcome.optionId === 'string'
        ? { outcome: { outcome: 'selected', optionId: outcome.optionId } }
        : { outcome: { outcome: 'cancelled' } };
    })
    .connect(v1.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));
  const close = ownProcess(child, connection, signal);
  void connection.closed.then(callbacks.disconnected);
  const { agent } = connection;
  const init = await agent.request<v1.InitializeResponse>(
    'initialize',
    { protocolVersion: v1.PROTOCOL_VERSION, clientInfo: info, clientCapabilities: { subagents: {} } },
    setupTimeout(),
  );
  if (init.protocolVersion !== v1.PROTOCOL_VERSION) throw new Error('Incompatible ACP protocol version.');
  const capabilities = init.agentCapabilities;
  const legacyModes = () => modes && !config.some((item) => item.id === 'mode' || item.category === 'mode');
  return {
    version: 1,
    get busy() {
      return connection.signal.aborted;
    },
    get options() {
      return legacyOptions(config, modes);
    },
    async open(cwd, existing) {
      const params = { cwd, mcpServers: [] };
      root = existing ?? undefined;
      // A v1 agent may return restored settings only when configOptions was requested.
      // An empty list keeps the saved values. Older adapters must not receive the field.
      const request = {
        ...params,
        sessionId: existing ?? '',
        ...(capabilities?.sessionCapabilities?.options && { configOptions: [] }),
      };
      replaying = !!existing && !capabilities?.sessionCapabilities?.resume;
      const result = !existing
        ? await agent.request<v1.NewSessionResponse>('session/new', params, setupTimeout())
        : capabilities?.sessionCapabilities?.resume
          ? await agent.request<v1.ResumeSessionResponse>('session/resume', request, setupTimeout())
          : capabilities?.loadSession
            ? await agent.request<v1.LoadSessionResponse>('session/load', request, setupTimeout())
            : undefined;
      replaying = false;
      if (!result) throw new Error('This agent cannot restore its session.');
      config = result.configOptions ?? [];
      modes = result.modes;
      root = existing ?? ('sessionId' in result ? String(result.sessionId) : undefined);
      if (!root) throw new Error('The agent returned no session ID.');
      return root;
    },
    async configure(sessionId, configId, value) {
      if (configId === 'mode' && legacyModes() && modes) {
        const before = modes;
        await agent.request('session/set_mode', { sessionId, modeId: value }, setupTimeout());
        // Some agents acknowledge silently. A mode reported meanwhile outranks the requested one.
        if (modes === before) before.currentModeId = value;
      } else
        config = (await agent.request('session/set_config_option', { sessionId, configId, value }, setupTimeout()))
          .configOptions;
    },
    async prompt(sessionId, text, inserted) {
      // V1 has no acknowledgment, so the prompt counts as inserted when the request leaves.
      const saved = inserted();
      const [{ stopReason }] = await Promise.all([
        agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }),
        saved,
      ]);
      return stopReason;
    },
    cancel: (sessionId) => agent.notify('session/cancel', { sessionId }),
    close: () =>
      closeProcess(
        close,
        root && capabilities?.sessionCapabilities?.close && !connection.signal.aborted
          ? agent.request('session/close', { sessionId: root })
          : undefined,
      ),
  };
}
