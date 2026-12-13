# @pi-kit/freehand

A private TypeScript implementation of the [Freehand paper](https://arxiv.org/abs/2612.02442v2)
for Node 24. The library runs the model loop. The host chooses the model, credentials, command
policy and session directory. The runtime has no Python, ACP or WSL dependency.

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

The example uses **unsandboxed local execution**. Commands run with the user's filesystem and
network access. Call the engine only after checking trust and permissions. To enforce a sandbox
or approval policy, supply the host's own `BashOperations` as `bash`. It must implement Bash,
honor cancellation and timeouts, and allow edits to the designated transcript. A denied operation
must never fall back to local execution.

On Windows, install [Git for Windows](https://gitforwindows.org/) and use its native Git Bash.
The helper checks the usual system and per-user installations. A host can supply an absolute
Bash executable as the second argument. On macOS and Linux it checks `/bin/bash` and `/usr/bin/bash`.
Use trusted installation paths outside the project.

## Contract

- Supply a physical chat model with tool calling and a runtime implementing `streamSimple`.
  Only the `bash` tool is registered. Commands run sequentially in `cwd`. The optional integer
  `timeout_s` defaults to 120 seconds. Combined output is capped at 64 KiB per command.
- Each call accepts a single user message. The promise resolves with final text and the cumulative
  usage meter. Events report text deltas, tool starts and results, transcript changes and usage.
  Use the resolved text for the final answer if the provider emitted no deltas. Aborting rejects
  the promise. Keep the run lock until it settles. The default ceiling is 1,000 model turns per call.
- Reuse the same directory, working folder and model on subsequent calls. Keep the directory
  private, outside the project and unique to this thread. Files contain plaintext. The host owns
  retention, cross-process exclusion and the user-visible transcript.
- The model can edit `transcript.json` between calls. It contains an `items` array of normalized
  chat messages. The checkpoint in `state.json` stores the last valid history, model identity and
  usage. A malformed edit retains the checkpoint. A changed model or folder stops the run. Each
  file is limited to 32 MiB. A hard interruption during a command leaves its effects unknown.
- The [Microsoft v0.1.5 prompt](https://github.com/microsoft/FreeHand/blob/v0.1.5/src/freehand/prompt.md)
  is embedded with its original line endings and final newline. The two substitutions describe the
  actual transcript path and the image block used by this library. See [NOTICE](NOTICE) for attribution.
  This implementation uses pi-kit's message format and has its own session files.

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
