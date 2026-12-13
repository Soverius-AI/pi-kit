# @pi-kit/freehand

A private TypeScript implementation of the [Freehand paper](https://arxiv.org/abs/2612.02442v2)
for Node 24. The library runs the model loop. The host chooses the model, credentials, command
policy and session directory. The runtime has no Python, ACP or WSL dependency.

In pi-kit, choose **Freehand** or **Freehand Extended** from the icon next to **New thread**
or the sidebar **+**, then choose a provider model. The first send binds that model to the session.
Extended adds skill discovery and enabled Pi extension and MCP tools. Freehand runs Bash with local
user permissions outside the sandbox. See [thread integration](../../doc/designs/freehand-engine.md).

## Use from the host

```ts
import { localBash, runFreehand } from '@pi-kit/freehand';

// Supply pi from the host's loadPi() and the authorized model from its runtime.
const result = await runFreehand(message, {
  cwd: absoluteWorktreePath,
  sessionDir: privateThreadDirectory,
  model,
  runtime,
  bash: localBash(pi.createLocalBashOperations),
  signal: controller.signal,
  onEvent(event) {
    if (event.type === 'text') displayDelta(event.delta);
  },
});
```

The optional `extended` host supplies additional instructions, tool schemas and a dispatcher.
The dispatcher gates every declared tool, including Bash. Pi-kit routes operations through
Pi's permission hooks and passes the checked arguments to the supplied Bash callback.
Standard mode leaves `extended` unset and preserves the exact upstream prompt.

The example uses **unsandboxed local execution**. Commands run with the user's filesystem and
network access. Call the engine only after checking trust and permissions. To enforce a sandbox
or approval policy, supply the host's own `BashOperations` as `bash`. It must implement Bash,
honor cancellation and timeouts, and allow edits to the designated transcript. A denied operation
must never fall back to local execution.

On Windows, install [Git for Windows](https://gitforwindows.org/) and use its native Git Bash.
The helper checks the usual system and per-user installations, including Scoop. A host can supply
an absolute Bash executable as the second argument. On macOS and Linux it checks `/bin/bash`,
`/usr/bin/bash` and the NixOS system profile.
Use trusted installation paths outside the project.

## Contract

- Supply a physical chat model with tool calling and a runtime implementing `streamSimple`.
  Only the `bash` tool is registered. The tool schema asks for a command and a short description.
  Commands run sequentially in `cwd`. The optional `timeout_s` overrides `bashTimeoutSeconds`
  (120 seconds by default, maximum 86,400). The allowlisted environment includes `FREEHAND_SESSION`.
  The host decides whether to grant the shell access to individual files in that directory.
- Each call accepts a single user message. The promise resolves with final text and the cumulative
  usage meter. Events report text deltas, tool starts and results, transcript changes and usage.
  Use the resolved text for the final answer if the provider emitted no deltas. Aborting rejects
  the promise. Keep the run lock until it settles. The default `maxTurns` is 1,000 per invocation.
  To steer a running task, provide a synchronous `takePending()` that drains queued text messages
  before each new round. A retry of the same request never drains the queue again.
- Reuse the same directory, working folder and model on subsequent calls. Keep the directory
  private, outside the project and unique to this thread. Files contain plaintext. The host owns
  retention, cross-process exclusion and the user-visible transcript. Use `onReady` to bind a new
  thread after its initial checkpoint exists and before adding the prompt. Set `requireExisting` on
  later runs to refuse a missing directory or checkpoint.
- The model can edit `transcript.json` between calls. It contains an `items` array of normalized
  chat messages. Malformed, linked and oversized edits are discarded. The checkpoint in
  `state.json` stores the history, model identity, meter and any pending batch. Until the provider
  accepts an edit, the checkpoint also keeps the previous history with new user messages and
  completed actions. On a content rejection, the engine can restore that history and retry once.
  An interrupted batch retains the command identities, known results and placeholders for unknown
  outcomes. The host should ask the user to inspect uncertain effects before continuing. Resuming
  never dispatches a historical command. A changed model or folder stops the run.
- The [Microsoft v0.1.5 prompt](https://github.com/microsoft/FreeHand/blob/v0.1.5/src/freehand/prompt.md)
  is embedded with its original line endings and final newline. The two substitutions describe the
  actual transcript path and the image block used by this library. See [NOTICE](NOTICE) for attribution.
  This implementation uses pi-kit's message format and has its own session files.

## Limits and recovery

- `toolOutputMaxChars` defaults to 40,000. The preview keeps both ends of a 64 KiB byte buffer.
  Truncated output is also streamed to a private `bash-*.log` when storage permits. The tool result
  and `tool_end.outputPath` identify it. Each editable transcript is limited to 32 MiB. The checkpoint
  allows up to three copies plus metadata. Full logs and pre-compaction archives are separate
  plaintext files. Set a storage quota and retire the whole private directory with the thread.
- `maxCostUsd` is an optional cumulative session budget. The engine checks it before each request,
  including retries and summaries. A single response can cross the limit. The meter counts SDK
  usage even for discarded tool batches and records summary calls separately from task turns.
  Supply `pricingPerToken` with USD rates for `input`, `output` and optionally `cacheRead` and
  `cacheWrite` to override SDK estimates. A missing price sets `costKnown` to false and prevents
  further requests under a configured cap. These estimates are independent of provider billing.
- `requestMaxRetries` and `streamMaxRetries` default to four and five respectively for transient
  failures. Backoff starts at `retryDelayMs` (1,000 by default) and honors Retry-After when
  available. `retryBudgetMs` bounds cumulative waiting for one invocation. Empty completions
  retry at most twice. When a `retry` event has `discardText` set, discard provisional text from
  the interrupted attempt. Truncated or duplicate calls never run. The next round gets feedback.
- The model normally manages its own history. Near the context limit, or once after a provider
  overflow, the engine can summarize earlier messages with the same model and no tools.
  Set `compaction: { enabled: true, thresholdTokens: 60000 }` to start earlier. Defaults reserve
  16,384 tokens and keep 20,000 recent tokens, scaled down for smaller windows. Summaries keep
  tool batches together. The original history is archived to `compaction-*.json` before replacement.
  An empty, incomplete or larger summary is discarded. An edit made during summarization takes
  precedence. Handle `ContextLimitError` when the remaining context still cannot fit.

## Verify

From the repository root, `pnpm exec nx test freehand` builds the package and runs the tests.
The provider test uses a loopback HTTP server. The shell tests run fixed commands in temporary
directories. No provider account is required.

### Optional live check in pi-kit

The [backend smoke test](../../apps/backend/src/pi/freehand.live.spec.ts) uses pi-kit's configured
OpenAI account and consumes model usage. Set `PI_KIT_FREEHAND_LIVE_MODEL` to an available model ID
for this command only. For example, from the repository root in Bash, run

```sh
PI_KIT_FREEHAND_LIVE_MODEL=gpt-6.2-sol pnpm exec vitest run --root apps/backend src/pi/freehand.live.spec.ts
```

In PowerShell, set `$env:PI_KIT_FREEHAND_LIVE_MODEL = 'gpt-6.2-sol'` before the same `pnpm` command
and clear it afterwards with `Remove-Item Env:PI_KIT_FREEHAND_LIVE_MODEL`. The test allows one
fixed Bash command to read a random value from a temporary file. It checks the streamed answer,
deletes the file, reopens the session and checks recall and cumulative token counts. With the
variable unset the live test is skipped.
