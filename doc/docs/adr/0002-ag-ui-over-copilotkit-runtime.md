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

### Local ACP threads

The public foreground route stays `pi`. The runner reads the thread binding on the host for
runs, replay and stop, including headless runs. `AcpAgent` shares the middleware, run lock,
workspace snapshot and event log. The background route `pi-bg` still serves pi background agents.

On the desktop, **Settings → Providers → Local ACP agents** checks for known executables
without launching them. Each switch controls visibility in **New thread** on this host.
Hiding an agent leaves existing threads bound to it. Detection checks installation only.
Install the adapter and configure its account on the host.

| Agent | Command | Optional absolute executable path |
|---|---|---|
| [Antigravity](https://antigravity.google/docs/cli/acp/) | `agy acp` | `PI_KIT_AGY_PATH` |
| [Codex](https://github.com/agentclientprotocol/codex-acp) | `codex-acp` | `PI_KIT_CODEX_ACP_PATH` |
| [Claude Code](https://github.com/agentclientprotocol/claude-agent-acp) | `claude-agent-acp` | `PI_KIT_CLAUDE_AGENT_ACP_PATH` |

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
