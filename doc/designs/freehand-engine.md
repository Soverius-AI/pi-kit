# Freehand as a TypeScript thread engine

Updated 2026-12-13. The [private library](../../packages/freehand/README.md) is implemented.
The backend adapter and desktop selection below are planned. Pi stays the default.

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

## What the library does today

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

## Desktop integration plan

### 1. Bind the engine to a thread

- Add `{ kind: 'freehand' }` to [`ThreadHarnessSchema`](../../libs/shared/protocol/src/threads.ts)
  and its display name. Select it in **New thread** on local desktops. Use the existing provider
  and model picker with tool-capable physical models. Bind the chosen model on the first run.
  For a different model, offer a new thread.
- Extend [the current thread constraint](../../apps/backend/src/db/migrations/0024_thread_harness.sql)
  with a new migration. Give Freehand rows their own discriminator, a null Pi session path and null
  ACP identifiers. Preserve existing rows, indexes and IDs. Persist the provider and model with
  the binding. Derive a private per-thread directory under the backend data root from a host-owned ID.
- Update [thread creation and placement](../../apps/backend/src/threads/threads.service.ts),
  [repository mapping](../../apps/backend/src/db/threads.repository.ts), deletion and reconciliation.
  Finish worktree placement before the first prompt. On restart block execution if a bound session
  or folder is gone. Keep history readable. Never fall back to a new session or another folder.
  Regenerate the API client and test migration of existing Pi and ACP rows.

### 2. Connect the runner and enforce policy

- Add a Freehand adapter to [`PiAgentRunner`](../../apps/backend/src/agui/pi-agent-runner.ts) on
  the existing foreground route. Dispatch by stored harness. Share run locks, workspace snapshots,
  Stop, reconnect and durable AG-UI replay. Move log-based history handling out of ACP-specific
  branches where Freehand needs it too.
- Resolve the SDK through [`loadPi`](../../apps/backend/src/pi/load-pi.ts) and apply
  [run policy](../../apps/backend/src/pi/run-policy.ts) to model access. Recheck project trust and
  [thread protection](../docs/thread-protection.md) before each run. Admit only local runs for the
  pilot. Reject unsupported restrictions and required prompt additions explicitly.
- **Local Bash is unsandboxed.** Display this before the first send. Supply a policy-aware executor
  for protected runs only when it can provide Bash and confine writable session access to the
  transcript. Until that is verified, refuse protected runs. Keep provider credentials out of
  command environments. Never use a renderer-supplied executable or a project-local shell.
- Map text deltas and tool events to AG-UI, assigning unique display IDs across turns. Show the
  meter separately. Close open blocks on error or cancellation and emit one terminal event.
  A renderer disconnect leaves the run alive. Require explicit review after an interrupted command.
  Delete only the selected thread's session data after its run has settled.

### 3. Ship and verify on all three platforms

- Add English and German setup, trust, interruption and recovery messages. Hide Pi-only tools and
  controls for Freehand threads. Package the [Microsoft notice](../../packages/freehand/NOTICE)
  alongside the application license and verify it survives bundling.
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
  transcript editing and desktop thread routing still need verification.
- Keep selection opt-in until tests pass. Compare quality, time and usage against Pi on the same
  tasks and models. For rollback, disable new Freehand runs and preserve existing histories.
