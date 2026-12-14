# ADR-0002: AG-UI over SSE, hosted by the open-source CopilotKit runtime

Status: Accepted
Date: 2026-10-15

## Context

The chat needs generative UI (A2UI), MCP Apps and human-in-the-loop. CopilotKit implements all
three on its AG-UI protocol and ships a first-party Angular package (`@copilotkit/angular`).
AG-UI's event model (run lifecycle, text, tool calls, reasoning, state, activity, custom) maps
cleanly onto pi's session events. CopilotKit documents two ways to reach a custom AG-UI backend
from Angular: `agents` (dev only) and `selfManagedAgents` (Enterprise licence). A third way,
used by CopilotKit's MIT project OpenDots, is to host `CopilotRuntime` from `@copilotkit/runtime`
and register an `AbstractAgent` subclass in its `agents` map; the frontend then uses
`runtimeUrl`. None of that needs a licence.

## Decision

- Transport: AG-UI over SSE, served by `CopilotRuntime` mounted in NestJS at `/api/copilotkit`.
- `PiAgent extends AbstractAgent` implements `run(input): Observable<BaseEvent>`, `clone()` and
  `abortRun()`, mapping pi events to AG-UI events:

  | pi | AG-UI |
  |---|---|
  | run accepted | `RUN_STARTED` |
  | `message_update` text delta | `TEXT_MESSAGE_START/CONTENT/END` |
  | thinking deltas | `REASONING_*` |
  | `tool_execution_start/update/end` | `TOOL_CALL_START/ARGS/END/RESULT` |
  | extension UI dialog (`confirm`, `select`, `input`, `editor`) | interrupt (`RUN_FINISHED` with `outcome: interrupt`), resumed via `resume` on the next run |
  | `agent_settled` | `RUN_FINISHED` |
  | error / abort | `RUN_ERROR`; a user stop ends with `RUN_FINISHED` instead |
  | everything else pi-specific | `CUSTOM` or `ACTIVITY_*` |

- Anything that is not conversation (thread list, tree, commands, settings, files) is plain REST
  on the same Nest server, not AG-UI.
- The frontend uses `provideCopilotKit({ runtimeUrl })` and `injectAgentStore` only; no
  `HttpAgent` in the browser.

### Thread engines

The public foreground route stays `pi`. The runner reads the saved thread binding for
runs, replay and stop, including headless runs. The background route `pi-bg` still serves
pi background agents. Two registries keep the foreground route independent of the list
of installed tools.

- `EngineRegistry` in `apps/backend/src/agui/engines/engine-registry.ts` resolves a thread kind to
  one host-scoped `EngineProvider`. The Nest factory in `agui.module.ts` registers
  `PiKitEngine` and `AcpSessions` (all local ACP agents).
  The provider binds each run to an agent, a history source and a stop handler. The runner
  owns middleware, snapshots, the thread lock, event logging and replay. Status, suspended
  approvals, engine changes and shutdown use the same provider instances.
- `AcpProviderRegistry` in `libs/shared/protocol/src/acp-providers/` holds the built-in
  executable definitions. The host checks installation and launches the approved command.
  The renderer reads the same definitions for names, logos and setup instructions.
  Requests carry a provider ID. Only trusted application code defines launch commands.

Keep each adapter and its tests together under `agui/engines/`, as in `acp/`.
Shared run input parsing lives in `agui/run-input.ts`. Adapters may use
the shared engine helpers without importing the runner or another adapter. The
`agui.module.ts` factory binds a state reader to `ThreadStatusService` so threads can
report activity and pending dialogs without depending on the engine registry.
Tests for persisted thread history and engine changes live in `threads/`.

`threadEnginePresets` in `libs/shared/protocol/src/threads.ts` supplies stable keys for
the thread picker and saved default. A missing preference or unavailable adapter falls
back to pi-kit for a new thread. The host checks that every advertised kind has an
implementation at startup. An existing thread keeps its binding even if an adapter is hidden.

To add a standard ACP agent, define an `AcpProviderDefinition` in its own file beside
`mistral-vibe.ts` and add it to the list in `acp-providers/index.ts`. Use a permanent ID,
a bare executable name, fixed arguments, an absolute-path override variable, a bundled
icon and setup steps. Cover the definition and detection in tests. No runner or picker
branch is needed.

For a new runtime with different execution semantics, implement `EngineProvider` and
register it in the module factory. Add the kind to `ThreadHarnessSchema`, storage and
the preset catalog. Define its host policy, history handoff and menu presentation.
Test startup, cancellation, approval ownership, replay and switching in both directions.

### Local ACP threads

On the desktop, **Settings → Providers → Local ACP agents** checks for known executables
without launching them. Each switch controls visibility in **New thread** on this host.
Hiding an agent leaves existing threads bound to it. Detection checks installation only.
Install the adapter and configure its account on the host.

| Agent | Command | Optional absolute executable path |
|---|---|---|
| [Antigravity](https://antigravity.google/docs/cli/acp/) | `agy acp` | `PI_KIT_AGY_PATH` |
| [Codex](https://github.com/agentclientprotocol/codex-acp) | `codex-acp` | `PI_KIT_CODEX_ACP_PATH` |
| [Claude Code](https://github.com/agentclientprotocol/claude-agent-acp) | `claude-agent-acp` | `PI_KIT_CLAUDE_AGENT_ACP_PATH` |
| [Mistral Vibe](https://github.com/mistralai/mistral-vibe/blob/main/docs/acp-setup.md) | `vibe-acp` | `PI_KIT_VIBE_ACP_PATH` |
| [Microsoft Freehand](https://github.com/microsoft/FreeHand/blob/main/docs/acp.md) | `freehand acp` | `PI_KIT_FREEHAND_ACP_PATH` |

Install Microsoft Freehand with `uv tool install --python 3.12 git+https://github.com/microsoft/FreeHand`.
Windows also requires Git Bash. Run `freehand login` or configure a provider in Freehand.
Click **Check again** in **Local ACP agents**. If needed, set `PI_KIT_FREEHAND_ACP_PATH`
to the absolute path of `freehand` (`freehand.exe` on Windows) and restart pi-kit.

Freehand manages its own model, tools and sessions. It can run Bash commands in the
trusted folder without requesting individual approvals from pi-kit. Existing Freehand and
Freehand Extended threads keep their transcript. The first new message passes conversation
history to a fresh ACP session. Private checkpoints from the old engine stay on disk.

[Install Mistral Vibe](https://github.com/mistralai/mistral-vibe#get-started) with
`uv tool install --python 3.14 mistral-vibe` on macOS, Linux or Windows. Run `vibe`
in the project folder to sign in or configure your model. In **Local ACP agents**, click
**Check again**. If discovery fails, point `PI_KIT_VIBE_ACP_PATH` at `vibe-acp`
(`vibe-acp.exe` on Windows) and restart pi-kit. Vibe uses its own configuration and
credentials, separate from the Mistral model provider in pi-kit.

The backend resolves a preset from known host installation directories or its path override.
The executable must be outside the workspace. The backend supplies fixed arguments and a
limited environment without provider credentials. It runs the adapter in the trusted thread
folder. Relayed requests, managed hosts and threads requiring pi's sandbox or run policy
cannot launch the agent.

`AcpSession` negotiates the protocol and capabilities over stdio with the official TypeScript
SDK. It sends text and exposes the model, mode and effort options the agent advertises.
`AcpEvents` maps text, emitted reasoning, tools and diffs to AG-UI. A permission request
interrupts the visible run while the process waits. The host resolves the matching dialog
with the selected native option ID. Paired clients and authorized Cloud workbench users
can inspect the transcript and approve, deny or cancel a live request on a linked desktop.
The runner checks the pending dialog and option before admitting a remote resume. Cloud
attaches the team model policy to every run request. A permission reply settles an existing
turn, so only new prompts go through model admission. A resume cannot spawn a process or
submit a new prompt. Stop cancels outstanding permissions and the prompt.

## Consequences

- The app depends on CopilotKit's open-source packages (`@copilotkit/runtime`,
  `@copilotkit/angular`, `@ag-ui/*`). Versions are pinned and upgraded together.
- `CopilotRuntime` is mounted by the Nest AG-UI controller and service; `PiAgentRunner` owns
  durable replay and run locks.
- Reconnect and replay use pi-kit's `PiAgentRunner`, registered with the runtime.
