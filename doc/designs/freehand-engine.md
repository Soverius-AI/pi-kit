# Add Microsoft Freehand as a local thread engine

Proposed 2026-12-13 against pi-kit `0cc0089`. This is an implementation plan. Pi stays the default.

## Recommendation

Offer **New thread → Freehand** on macOS, Linux and Windows. Require the official Microsoft
system prompt and support the Windows desktop through WSL 2 in the first release. Freehand runs the
model loop. Pi-kit provides chat, workspace selection, change review, Stop and durable history.

The [Freehand paper by Zeng et al.](https://arxiv.org/abs/2612.02442v2) describes a short runtime prompt,
one Bash tool with model-selected timeouts, an editable working transcript and feedback about context,
tokens, cost and elapsed time. Freehand should own all four. Keep Pi prompts, tools, compaction and
credentials out of that loop. The authors report different results by model strength, so evaluate it as
an option before making performance claims.

### Why ACP

Microsoft ships [`freehand acp`](https://github.com/microsoft/FreeHand/blob/v0.1.5/docs/acp.md).
The Agent Client Protocol (ACP) carries prompts, streamed replies, tool results, cancellation and
session loading over local standard input and output. Pi-kit's [existing ACP integration](../docs/adr/0002-ag-ui-over-copilotkit-runtime.md#local-acp-threads)
already handles run locks and reconnects. Freehand manages the prompt, editable transcript,
meter and model account. There is no extra network service to deploy.

The [headless JSON CLI](https://github.com/microsoft/FreeHand/blob/v0.1.5/docs/usage.md) also streams
events and exposes usage. It would require another event mapper, process cancellation path and resume
adapter. ACP offers less usage detail and no model picker in 0.1.5. Those trade-offs are acceptable for
threaded chat. Preserving the official system prompt requires one change to session creation.

### Official prompt contract

Use the [released `prompt.md`](https://github.com/microsoft/FreeHand/blob/v0.1.5/src/freehand/prompt.md)
from `freehand-ai==0.1.5` verbatim. Pin its SHA-256 to
`aea7a9a804c2c1fa32fc42b90b36dd4cc49cc320afddf1f8ea624766e010802c`.
Let [Freehand's loader](https://github.com/microsoft/FreeHand/blob/v0.1.5/src/freehand/runtime/agent.py#L911-L923)
substitute only `{transcript_path}` and the provider's `{image_part}`. Keep pi-kit instructions,
display notes and progress instructions out of the system prompt. Freehand's normal per-turn meter
and trusted project context remain separate.

In 0.1.5, [ACP `session/new`](https://github.com/microsoft/FreeHand/blob/v0.1.5/src/freehand/acp.py#L339)
selects [interactive mode](https://github.com/microsoft/FreeHand/blob/v0.1.5/src/freehand/session.py#L581-L583).
That appends a note and enables progress instructions by default. Disabling progress alone leaves
the interactive note. Use this sequence for Freehand only.

1. After admission, use a small host-owned helper with the pinned installation's Python in isolated
   mode (`-I`). Verify version and template digest. Create a fresh session in the resolved working
   directory with `session.create(Path.cwd(), interactive=False, overrides={"progress_updates": False})`.
   Return the new ID privately. Leave the user's global settings untouched.
2. Verify the saved prompt, working directory and disabled progress setting before each load.
   Refuse an incompatible package, missing template, changed prompt or conflicting request override
   before a model call. Keep history readable and report the repair needed.
3. Launch `freehand acp` from the same environment. Require ACP v1 and `loadSession`. Pass the ID to
   [`AcpSession.open(id)`](../../apps/backend/src/agui/acp-session.ts) so the first turn and subsequent
   restarts use `session/load`. Bind once before dispatch. Never create a replacement on a failed load.

The helper depends on an internal Python API. Keep that dependency in one place. Review the digest
and rerun the request comparison on upgrades.

### Compatibility evidence

On macOS, a temporary test used pi-kit's `AcpSession`, [Freehand 0.1.5](https://pypi.org/project/freehand-ai/0.1.5/)
and a scripted local Responses endpoint. The default ACP session sent both additions. The sequence
above produced **4 of 4 exact matches** against the rendered official prompt, even with progress
enabled globally. Only `bash` was exposed. A command returned output, Stop prevented a delayed file
write and a new process loaded the same ID and continued without duplicating text. The existing 35 ACP
backend tests also passed. Windows, Linux, packaged desktop setup and live providers remain unverified.

## Implementation sequence

### 1. Register the preset and enforce host policy

- Add one entry to [`ACP_PROVIDERS`](../../libs/shared/protocol/src/threads.ts).

  ```ts
  { id: 'freehand', name: 'Freehand', executable: 'freehand', args: ['acp'], pathVariable: 'PI_KIT_FREEHAND_PATH' }
  ```

- For the pilot, require a local host opt-in (`PI_KIT_ENABLE_FREEHAND=1`) on all three platforms because
  Freehand can run shell commands without confirmation. Document how to start the host with that
  setting and find **Settings → Providers → Local ACP agents**.
  Share the check across [discovery](../../apps/backend/src/agui/acp-providers.controller.ts),
  [thread creation](../../apps/backend/src/threads/threads.service.ts) and
  [each prompt](../../apps/backend/src/agui/acp-agent.ts), including headless requests and warm sessions.
  Omit the preset from discovery when disabled. Keep replay, Stop and deletion usable. The existing
  **Show in New thread** switch only changes menu visibility.
- Keep automatic discovery passive. Resolve the executable and its Python environment outside the
  workspace at launch. Use fixed arguments with `shell: false`, retain the environment allowlist
  and pass `mcpServers: []`. Freehand can still use its own configured servers. Check ACP v1 and
  session loading on connection. Give actionable errors for
  missing or incompatible installations and missing login. Never accept a command, path or credentials
  from the renderer as launch settings.
- Preserve `RunPolicyScope`, `prepareAcpRun`, project trust and model admission checks. Reject relayed
  prompts, managed hosts and runs requiring Pi sandboxing or policy enforcement. A folder without Pi
  resources can pass [`allowsExternalAgent`](../../apps/backend/src/pi/trust.service.ts) without a prior
  trust decision. Keep the Freehand warning visible even there.

**Exit test** — The first permitted prompt loads a verified session in the final working directory.
An ineligible request cannot start a process or send a prompt to an existing one.

### 2. Run from the Windows desktop through WSL 2

Keep Electron, the backend and file review on Windows. Run the helper and Freehand inside the
same WSL 2 distribution. [Microsoft's supported platforms](https://github.com/microsoft/FreeHand/tree/v0.1.5#install)
include Linux under WSL 2. Version 0.1.5 has no native Windows runtime. A Windows user needs a
configured distribution with Bash, Git and the pinned Freehand installation.

- **Setup.** Check for the system `wsl.exe`. On an explicit setup action, [list installed distributions](https://learn.microsoft.com/en-us/windows/wsl/basic-commands)
  and let the user select a WSL 2 distribution. Expose host-generated choices through a local-only
  settings endpoint. Accept only a listed ID, store it on the host and regenerate the API client.
  Guide installation and `freehand login` inside that distribution as the same non-root Linux user.
  Distinguish missing
  WSL, unavailable distribution, missing package and missing login. Never install or change a
  distribution on the user's behalf during detection. The generic Windows resolver looks for
  `freehand.exe`, so route Freehand discovery and launch through the WSL adapter instead.
- **Paths.** Split the launch description in [`acp-session.ts`](../../apps/backend/src/agui/acp-session.ts)
  into the host folder used by pi-kit and the agent folder sent to ACP. After final workspace placement,
  convert Windows drive paths with `wslpath` inside the chosen distribution, resolve the Linux folder
  and verify it maps back to the same host directory. Support [WSL filesystem paths](https://learn.microsoft.com/en-us/windows/wsl/filesystems)
  for that distribution. Reject mismatched shares and unavailable mounts. For linked worktrees, verify
  both Git installations resolve the same checkout and branch before dispatch. If Git metadata refers
  to an inaccessible Windows path, block the run and offer a new thread in the main checkout.
- **Launch.** Use the absolute system launcher with an argument array equivalent to
  `wsl.exe --distribution <name> --user <user> --cd <linux-cwd> --exec <absolute-linux-freehand> acp`.
  Run the fixed helper through the same [launcher options](https://github.com/microsoft/WSL/blob/master/src/windows/inc/wsl.h).
  Validate the selected distribution against host inventory and resolve the environment outside the
  project in Linux. Use pipes, avoid shell interpolation and keep prompts off the command line.
- **Recovery.** Persist the distribution identity, Linux user and canonical agent folder alongside the
  private session binding. On restart, revalidate all three even if the default distribution changed.
  Refuse a different target. On Stop, send `session/cancel` first. If the launcher dies, verify the
  owned Linux process and command have exited before releasing the run. Never terminate the whole
  distribution.

**Exit test** — From a packaged Windows app, edit a file under a Windows path with spaces and Unicode,
review the Windows diff, cancel a delayed write and continue the same session after restart. Repeat
with a WSL-hosted checkout. Both must pass for release.

### 3. Make setup and execution risk clear

- Add a Freehand branch to [Providers setup](../../libs/settings/feature-providers/src/lib/providers-section.html).
  Replace the generic npm instructions for this preset with `uv tool install --python 3.12 freehand-ai==0.1.5`,
  `freehand login` and **Check again**. Explain the optional absolute path override and that detecting
  an installation does not verify login. On Windows, show the selected distribution and run setup
  inside it. Account, model defaults and project instructions belong to Freehand.
- Have [`AcpProvidersStore`](../../libs/shared/data-access/src/lib/acp-providers.store.ts) distinguish
  an omitted Freehand preset from an eligible host reporting `installed: false`. Offer setup only on
  eligible hosts. Reuse the [sidebar](../../libs/threads/feature-sidebar/src/lib/thread-sidebar.html)
  choice and thread badge for installed, visible agents.
- Show this warning in setup and in the [composer](../../libs/chat/feature-composer/src/lib/composer-toolbar.ts)
  before the first send, with English and German translations. Keep an unsandboxed indicator on later turns.

  > Freehand runs commands as your user without asking. It can access files outside this project, use
  > your credentials and connect to the network. Use it only with trusted work.

  The [upstream security model](https://github.com/microsoft/FreeHand/blob/v0.1.5/docs/security.md)
  provides no per-command approval. WSL can access mounted Windows files. A worktree isolates changes only.
  Freehand may retain plaintext sessions after pi-kit history is deleted.
- Keep text-only input for the pilot. Version 0.1.5 exposes no model or mode selector over ACP. Show the
  engine name and avoid promising Inbox approvals, Pi usage figures, attachments or background agents.

**Exit test** — A user can distinguish missing installation from missing login, see the warning before
running a command, start a Freehand thread and return to a separate Pi thread.

### 4. Verify continuity and failure handling

Use the existing foreground `pi` route and [`PiAgentRunner`](../../apps/backend/src/agui/pi-agent-runner.ts).
Store `{ kind: 'acp', agentId: 'freehand' }` with a null Pi session path. The current
[thread schema](../../apps/backend/src/db/migrations/0024_thread_harness.sql) already supports this.
Add a small migration for a private Freehand runtime binding keyed by thread ID. Save the runtime
identity, agent folder, package version and prompt digest in the same transaction as
[`bindAcpSession`](../../apps/backend/src/db/threads.repository.ts). Remove it on thread deletion.
Existing Pi and other ACP rows need no backfill.

| Scenario | Expected behavior |
|---|---|
| First prompt | Prepare and load the verified session once. Stream text and tool events. Keep one terminal event per run. |
| Long command | [Freehand](https://github.com/microsoft/FreeHand/blob/v0.1.5/src/freehand/acp.py) sends cumulative output. Keep [`AcpEvents`](../../apps/backend/src/agui/acp-events.ts) showing one final tool result. Defer live output previews. |
| Stop or disconnect | Stop sends `session/cancel` and waits for settlement. A renderer disconnect leaves the run alive. Test forced process loss separately. |
| Restart | Load the exact ID and original folder with `session/load`. Ignore replayed notifications during load. The AG-UI log owns visible history even when the model edits its working context. |
| Missing folder or failed restore | Block the prompt, preserve readable history and offer a fresh thread. Never silently change folder, engine or session. |

## Release checks

1. Extend [the ACP tests](../../apps/backend/src/agui/acp-agent.spec.ts) and [fixture](../../apps/backend/src/agui/fixtures/agent.mjs)
   with Freehand's actual arguments, empty options, cumulative output, cancellation, load-only restoration
   and login error. Cover disabled hosts, spoofed launch details, revoked trust, sandbox requirements and
   concurrent prompts. Verify unchanged behavior for Pi and the other ACP agents.
2. Test detection, visibility, setup copy, the warning and history-only recovery in the renderer. Run
   `pnpm exec nx run-many -t test -p backend shared-data-access settings-feature-providers threads-feature-sidebar chat-feature-composer`,
   `pnpm run check:i18n` and `pnpm run api:openapi --check`.
3. Turn the [upstream smoke test](https://github.com/microsoft/FreeHand/blob/v0.1.5/tests/acp_sdk_smoke.py)
   into an offline contract test driving pi-kit's client. Use a temporary home and a scripted endpoint
   in the same OS as Freehand. Compare the full system field before and after a tool call and restart
   against the pinned template with only the two substitutions. Include negative tests for a changed
   template, a default interactive session and a progress override. Keep paid model calls out of CI.
4. Run packaged acceptance on macOS, Linux and a real Windows host with WSL 2. Exercise setup, a small
   edit, diff review, cancellation, restart, continuation and deletion. Include a changed default distro,
   missing mount, lost launcher and an unrelated WSL process that must survive Stop. Mocked launcher
   tests on Windows CI complement the real WSL run.
5. Before widening availability, compare Pi and Freehand on the same bug fix, refactor and long-context
   task with matched models, budgets and clean checkouts. Record tests passed, elapsed time, provider-reported
   cost where available and manual interventions. Require the lifecycle and policy checks to pass on all three
   platforms. To roll back, stop active runs, unset the pilot flag and restart the host. Preserve thread
   bindings and transcripts.
