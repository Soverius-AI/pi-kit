# Freehand as a TypeScript thread engine

Updated 2026-12-13. **pi-kit is the initial default.** Choose **Settings → General → Preferences → Default engine**
to change what **+**, **New thread** and the keyboard shortcut use on this device. The icon beside **+**
or **New thread** overrides the default once. If a preferred ACP adapter is hidden or unavailable,
new threads fall back to pi-kit. Select a model before the first Freehand send.

## Choosing a Freehand mode

The engine menu offers **Freehand** and **Freehand Extended**. Either can be the default on a
local device. Both use the same provider picker. Refresh it after connecting another provider.
The first send saves the provider and model ID together, so two providers can offer the same
model ID. Virtual Pi routing models are excluded.

**Freehand** uses Microsoft's pinned prompt and Bash as its only tool.

**Freehand Extended** adds instructions after that prompt. It starts an
[in-memory Pi tool host](../../apps/backend/src/pi/freehand-tools.ts) for each user prompt.
Freehand still drives the model loop, transcript and compaction.

- Pi discovers skills using its normal project trust rules. Freehand gets the names,
  descriptions and paths of model-invocable skills and can read their files using Bash.
- The model uses `pi_search` to discover available extension and MCP tools and `pi_call`
  to invoke them. Pi validates arguments and applies its tool hooks, including for Bash.
  Hidden tools stay hidden. The set can change while MCP servers connect.
- Computer Use must be enabled in Settings and have the necessary OS permissions.
  Its extension decides which actions ask for approval. Session grants end with the
  current prompt. Tool images go to vision-capable models. Text-only models get a notice.
- Approval dialogs suspend the run. Stop cancels the pending operation. An authorized
  paired client can answer a live request by its ID. New prompts and engine changes stay
  on the local host. The Cloud client hides Pi model and branch controls for local agents.

Freehand accepts text input in either mode. Pi's slash-command and attachment pickers,
interactive MCP Apps, Pi session trees and steering are unavailable. Switching between
the two modes keeps the conversation and starts a fresh Freehand session.

## Decision

Run the [Freehand approach](https://arxiv.org/abs/2612.02442v2) inside pi-kit's Node backend using
`@pi-kit/freehand`. The library owns the agent loop, working memory, usage meter and single Bash tool.
Reuse the existing provider accounts through [`createModelRuntime`](../../apps/backend/src/pi/model-runtime.ts)
and inject the shell implementation after the host checks its policy. This works with the TypeScript
runtime already shipped with pi-kit. Users need no Freehand CLI, separate login, Python or WSL.

### Why the original ACP proposal changed

Microsoft's [ACP interface](https://github.com/microsoft/FreeHand/blob/v0.1.5/docs/acp.md) was a good
fit for a standalone Python process. Pi-kit already knows how to stream, stop and restore external
agents. That design required a second runtime and a WSL distribution on Windows. The default ACP
session also adds interactive and progress instructions to the model's prompt. An in-process library
can call the model directly using the exact template. Leave the existing ACP agents unchanged.

## How standard Freehand works

1. [`runFreehand`](../../packages/freehand/lib/index.ts) loads a private session for a working folder
   and physical model. It passes the new user message, working history, official system prompt and
   one tool to `ModelRuntime.streamSimple`. The library can drain queued user messages between
   rounds. The host supplies the provider and shell without starting a Pi agent session.
2. [The template](../../packages/freehand/lib/prompt.ts) is Microsoft's
   [v0.1.5 prompt](https://github.com/microsoft/FreeHand/blob/v0.1.5/src/freehand/prompt.md) under
   [its MIT license](../../packages/freehand/NOTICE). A test pins its original SHA-256 to
   `aea7a9a804c2c1fa32fc42b90b36dd4cc49cc320afddf1f8ea624766e010802c`.
   Substitute the transcript path and the normalized image format. Review the template and digest
   together on upstream changes.
3. [Bash calls](../../packages/freehand/lib/bash.ts) run in order with model-selected timeouts.
   The host provides the executor. The native helper uses Git Bash on Windows and system Bash
   on macOS and Linux. A missing executable is an actionable setup error. Stop propagates through
   the same abort signal to model requests and command execution.
4. [Working memory](../../packages/freehand/lib/transcript.ts) is a model-editable JSON transcript.
   Validate changes, retain the current reply and tool results, then append resource feedback.
   The checkpoint retains a rollback copy until the provider accepts the edit, including new
   instructions and completed actions. The model cannot register tools or replace the system
   prompt by editing history. Restored calls are inert. Pending command identities and known
   results survive a crash. Uncertain effects require inspection before resuming.
5. The host receives text, tool, transcript and meter events. A final answer ends the loop.
   Tool output and session files are bounded. The durable UI log must remain independent of
   working memory so the user can still inspect commands the model pruned. Include private
   output logs and compaction archives in the thread's storage quota and deletion policy.
6. [Provider handling](../../packages/freehand/lib/model.ts) meters reported usage before
   validating command batches, checks the session cost limit and bounds retries. On a
   stream retry, discard provisional text from that attempt. Never replay completed commands.
7. [Context compaction](../../packages/freehand/lib/compaction.ts) is a fallback near the model
   limit. A host may opt into an earlier threshold. A separate request with no tools summarizes
   older history. Keep recent tool batches paired and prefer concurrent transcript edits.
   [The library contract](../../packages/freehand/README.md#limits-and-recovery) lists defaults.

## How threads work

The [engine menu](../../libs/threads/feature-sidebar/src/lib/thread-engine-menu.ts) is available
on the local host. The [composer](../../libs/chat/feature-composer/src/lib/composer-toolbar.ts)
lists available physical models from the configured providers. Choose a local folder or worktree
before sending the first message. The engine beside the title switches an idle local app thread in place.
A switch keeps the thread ID, project, branch and draft. Active runs and approvals must finish first.
Freehand binds a model on its first send in each new session.

[Migration 0026](../../apps/backend/src/db/migrations/0026_thread_engine_changes.sql) keeps the Pi
session path and its position in the conversation while a different engine is active. The server
uses the stored transcript to transfer user and assistant text. Tool results, attachments,
reasoning and engine-specific state stay out of the handoff. Pi resumes its existing tree and
imports only later turns. Freehand seeds a fresh checkpoint with role-tagged messages. ACP
receives a JSON transcript as context with the next prompt. The stored user prompt remains
unchanged. No model request is made just by switching. The backend checks the engine revision
again before admitting a prompt. It stages Pi imports beside the session file and publishes them
only after claiming the unchanged thread. [Migration 0027](../../apps/backend/src/db/migrations/0027_engine_display.sql)
keeps tool cards for imported turns in the UI across reconnects.
[Migration 0028](../../apps/backend/src/db/migrations/0028_freehand_extended.sql) stores the
opt-in flag. Existing Freehand threads stay in standard mode.

[Migration 0025](../../apps/backend/src/db/migrations/0025_freehand_threads.sql) preserves Pi and
ACP threads and keeps their identifiers separate from Freehand sessions. The backend derives the
private directory from the thread ID under its data root. A durable checkpoint must exist before
the backend binds a model. After binding, a missing checkpoint or folder blocks execution and
leaves the conversation readable. Deleting the thread removes its private directory.

[PiAgentRunner](../../apps/backend/src/agui/pi-agent-runner.ts) selects the engine from the stored
thread and shares run locks, workspace snapshots, Stop, reconnect and durable AG-UI history.
[FreehandSessions](../../apps/backend/src/agui/engines/freehand/freehand-agent.ts) uses the local model runtime and
streams text, command arguments, output and usage. The model can edit its own working memory.
The user can still inspect commands and messages in the AG-UI history.

**Freehand runs Bash outside the sandbox with the user's permissions.** The composer makes this
visible before sending. The backend checks folder trust and rejects new remote, protected and governed
runs. Use only a trusted project and trusted extensions. A command left pending after
a crash requires the user to check the workspace before continuing. Windows requires Git Bash.

## Verification

- The [Freehand runner tests](../../apps/backend/src/agui/engines/freehand/freehand-agent.spec.ts)
  exercise real local Bash with a scripted provider, restart, model binding, missing checkpoint
  recovery and policy checks.
- The [Extended tests](../../apps/backend/src/agui/engines/freehand/freehand-extended.spec.ts)
  use a real stdio MCP server and the shipped Computer Use extension with a simulated native driver.
  They cover permissions, denied actions, image results and cancellation.
- [Thread tests](../../apps/backend/src/threads/thread-engine-switch.spec.ts) cover history across
  engine switches. The [deletion tests](../../apps/backend/src/threads/thread-deletion.spec.ts)
  cover cleanup. The [database tests](../../apps/backend/src/db/instance.repository.spec.ts)
  exercise upgrades from Pi and ACP databases. The sidebar and chat tests cover the default
  engine and per-thread model selection.
- The backend build copies [Microsoft's MIT notice](../../packages/freehand/NOTICE) to
  `packages/freehand/NOTICE` in the packaged backend.
- Run `pnpm exec nx test freehand`. The [engine tests](../../packages/freehand/tests/engine.test.mjs)
  cover the prompt hash, actual shell execution, editable history, cancellation, timeout, restart
  and malformed input. [Recovery tests](../../packages/freehand/tests/recovery.test.mjs) exercise
  rollbacks, accounting, retry budgets and simulated Windows file locks. [Compaction tests](../../packages/freehand/tests/compaction.test.mjs)
  cover context overflow, concurrent edits and summary isolation. The [provider test](../../packages/freehand/tests/provider.test.mjs) inspects
  requests sent by the real model SDK to a scripted loopback endpoint. No paid calls are required.
- The package tests passed on macOS and in the Linux ARM64 release container.
  The [Windows CI job](../../.github/workflows/check.yml) runs the suite with Git for Windows.
  Confirm its result before release. On each
  packaged desktop, exercise paths with spaces and Unicode, an isolated worktree, diff review,
  Stop during a delayed write, restart, continuation and deletion. On Windows also check missing
  Git Bash and a nonstandard installation.
- The [opt-in backend check](../../packages/freehand/README.md#optional-live-check-in-pi-kit)
  passed with `openai/gpt-6.2-sol` on macOS, including a real Bash read, streamed text and
  session recall. A separate live run forced compaction and recovered a random reference code
  from the summary alone. The summary had no tools and its usage counted toward the session
  budget. A local coding exercise used `loadPi`, the backend model runtime and
  pi-kit's sandbox with restricted commands. Sol fixed two comparison operators in a temporary
  TypeScript file, taking the fixture from four passing cases to six out of six. The exercise
  used a fixed edit template and kept the session directory in `protectedPaths`. Protected
  runs remain unavailable in the app.
- In the local web app, both Engine menus opened Freehand threads. A scripted provider requested
  a Bash file read, and the tool and result survived a page reload. The next **+** created a pi-kit thread.
