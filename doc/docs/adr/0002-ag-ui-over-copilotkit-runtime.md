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
  one host-scoped `EngineProvider`. The Nest factory in `engines.module.ts` registers
  `PiKitEngine` and `AcpSessions` (all local ACP agents).
  The provider declares its history source and binds each run to an agent and a stop handler. The runner
  owns middleware, snapshots, the thread lock, event logging and replay. Status, suspended
  approvals, engine changes and shutdown use the same provider instances.
- `AcpProviderRegistry` in `libs/shared/protocol/src/acp-providers/` holds the built-in
  executable definitions. The host checks installation and launches the approved command.
  The renderer reads the same definitions for names, logos and setup instructions.
  Thread requests carry a provider ID. The desktop also supports custom agents.
  Only the local desktop bridge can save a command after native confirmation.

Keep each adapter and its tests together under `agui/engines/`, as in `acp/`.
Shared run input parsing lives in `agui/run-input.ts`. Adapters may use
the shared engine helpers without importing the runner or another adapter. The
`engines.module.ts` factory binds a state reader to `ThreadStatusService` so threads can
report activity and pending dialogs without depending on the engine registry.
Tests for persisted thread history and engine changes live in `threads/`.

### Who owns a branch

pi-kit resolves a requested cut on a user turn while the thread is idle. Portable
edits identify the saved transcript revision. Native Pi edits and navigation
identify the thread, engine revision and target entry. Pi keeps earlier entries
when a model change or another prompt moves the leaf, so the target stays valid.
Switching engines invalidates the revision. Older remote clients can send a Pi
turn ID alone in `piKitBranchFrom`. The host resolves it as a cut before that
turn under the thread lock.

A provider can return a native target from `nativeBranch` for that cut. Pi uses its own
session tree and records prompt metadata only when the SDK accepts the prompt. When an
event-backed provider omits the hook or returns `undefined`, `prepare` receives the
selected prefix as text for a fresh session. Throwing rejects the request.

To accept a branch, an event-backed agent emits `RUN_STARTED` with the current thread,
run and submitted user message in `input`. A bare start does not accept a branch. The
agent waits for `committed` before exposing output or replacing the old session.
A refusal, invalid start, cancellation before publication or failed write rejects this
promise and preserves the previous path.

ACP opens a candidate session and holds its output until the host publishes
the branch. For v1, dispatch is the earliest available signal. For v2, the agent
acknowledges insertion. Both can start work before the database transaction
finishes. On failure the host discards the candidate and keeps the previous
history. It cannot undo external actions the agent has already taken.

### Confirming a prompt

The event that confirms a prompt carries its message ID in `metadata.piKitAccepted`.
Pi shows the user input at the start of the run with this field set to `false`.
Once Pi takes an ordinary prompt it sends a `pi.accepted` event. ACP can confirm
an ordinary prompt on the start event itself. For an edit, the receipt travels
on the snapshot of the new branch. A later model error does not undo acceptance.

A connector talking to an older host accepts a start that includes the submitted
message and omits the receipt field. With a newer host it waits for a receipt
or refusal. Pi can still be preparing a prompt when the connector must answer.
At that deadline, a started ordinary run counts as accepted, as it did before
receipts. A later error belongs to the run.

An edit still needs confirmation that the branch was saved. If the deadline
expires during an edit or the stream breaks before a decision, the connector
reports unknown delivery. A metered edit can still get a decision after the
deadline. Retrying with the same operation ID returns the recorded result
without resending the prompt within the replay window.

### ACP settings and recovery

Each thread remembers the model and effort of the last prompt sent to its ACP agent.
After a restart or a path change, option discovery, ordinary prompts and branches all
start from that selection, as far as the agent still offers it. Explicit selections take
precedence. Switching agents clears the saved options. The database never stores
permission modes in these settings.
A saved choice applies only while the agent still treats it as model or effort.
If the agent refuses to restore a saved choice, discovery marks it with an `error`.
Sends fail until the user picks another value or a retry works.

A branch inherits the live session's permission mode unless the user chooses a
replacement. If the new session cannot honor that mode, the host refuses the
edit before publishing the branch. This includes a mode shown by a resumed
preview. Cloud users can select only model and effort.

The desktop sends the category of each explicit choice with its ID. For older
clients, the host checks the options shown by the original session. A branch
cannot infer permission to change modes from an ID on a newly opened session.
Changing the model can change the available settings, so the host checks each
subsequent choice against the updated options before applying it.

Switching engines passes the full conversation as masked text. Selecting a saved
path or sending a portable branch limits the serialized text context to 256 KiB.
The host refuses larger selections so the user can choose an earlier cut.

Switching back to Pi verifies the parked session. Older bindings stored only
a turn count, which could include a prompt that failed while Pi was opening.
The host restores missing prompts only when the log identifies the failed runs
and the native path ends at the last verified turn. A confirmed missing file
allows explicit recovery from saved messages and branches. A changed file or
an inaccessible folder blocks the switch.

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

On the desktop, open **Settings → Providers → ACP agents** and click **+**, or choose
**Add ACP agent…** in the thread engine menu. The chooser checks for executables
without launching them. Add a preset to see its setup instructions. Configure the
agent’s account on this computer and click **Check again** after installing it.
**New thread** offers pi-kit and the agents you added that pi-kit can detect. A previously
saved ACP default stays selected when available. Removing a preset from the list leaves
its existing threads usable.

**Custom configuration** accepts a local executable and one literal argument per line.
The desktop requests confirmation before saving the command in its local
`acp-agents.json` file. Keep credentials out of the arguments. Removing a custom
configuration preserves the transcript. Switch engines to continue that thread.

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

The backend resolves presets from known installation directories or their path overrides.
A custom agent may use a command in those directories or an absolute path.
The executable must be outside the workspace. The backend supplies the saved arguments and a
limited environment without provider credentials. It runs the adapter in the trusted thread
folder. Relayed requests, managed hosts and threads requiring pi's sandbox or run policy
cannot launch the agent.

The host requests [ACP v2 Preview](https://agentclientprotocol.com/protocol/v2/migration)
on each connection. An agent selecting v1 or declining the v2 initialization gets a
fresh v1 connection with the subagent capability. Negotiation ends before session
setup. Errors opening a session or submitting a prompt never cause a protocol retry.
The official TypeScript SDK handles both versions. `acp-v1.ts` adapts the legacy
methods, modes, command lists, tool calls and permissions to the same session interface.

Selecting a trusted local ACP thread opens its session for model, thinking, mode
and slash command discovery. The first send reuses the session. A v2 prompt response
acknowledges insertion. Foreground state changes determine completion, cancellation
and failure. A v1 prompt completes with its response. For v2 we resume without a
history cursor because the AG-UI log already owns the transcript.

The [Agents panel](../background-agents.md#local-acp-agents) uses local activity snapshots.
The thread status channel carries only an invalidation with the thread ID. A local
action resolves an opaque handle on the same connection and checks the current
capabilities or pending permission before sending anything to the agent.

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
