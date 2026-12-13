# Add Microsoft Freehand as a local thread engine

Proposed 2026-12-13 against pi-kit `0cc0089`. This is an implementation plan. Pi stays the default.

## Recommendation

Offer **New thread → Freehand** on a local Mac or Linux desktop. Run the user's installation of
[`freehand acp`](https://github.com/microsoft/FreeHand/blob/v0.1.5/docs/acp.md) through pi-kit's existing
Agent Client Protocol (ACP) client. Freehand runs the model loop. Pi-kit provides chat, worktrees,
change review, the Stop button and durable history through its [existing ACP integration](../docs/adr/0002-ag-ui-over-copilotkit-runtime.md#local-acp-threads).

The [Freehand paper by Zeng et al.](https://arxiv.org/abs/2612.02442v2) describes a short runtime prompt,
one Bash tool with model-selected timeouts, an editable working transcript and feedback about context,
tokens, cost and elapsed time. Freehand should own all four. Keep Pi prompts, tools, compaction and
credentials out of that loop. The authors report different results by model strength, so evaluate it as
an option before making performance claims.

### What already works

On macOS, a temporary test passed the proposed preset directly to the existing
[`AcpSession`](../../apps/backend/src/agui/acp-session.ts) using
[`freehand-ai` 0.1.5](https://pypi.org/project/freehand-ai/0.1.5/), an empty home and a scripted loopback
model endpoint. The model requests exposed only `bash`. A command returned its output, Stop cancelled a
second command before its delayed file write, and a fresh process loaded the saved ID in the same folder
and answered a follow-up without repeating the prior reply. The existing 35 ACP backend tests also passed.
This checks protocol compatibility. Desktop selection, real provider sign-in, model quality and Linux
still need validation. To reproduce the check, adapt the [upstream smoke test](https://github.com/microsoft/FreeHand/blob/v0.1.5/tests/acp_sdk_smoke.py)
to drive `AcpSession`. Point the backend process at a temporary `HOME` with a test-only
`.freehand/config.json`. Its child environment omits `FREEHAND_HOME`.

## Implementation sequence

### 1. Register the preset and enforce host policy

- Add one entry to [`ACP_PROVIDERS`](../../libs/shared/protocol/src/threads.ts).

  ```ts
  { id: 'freehand', name: 'Freehand', executable: 'freehand', args: ['acp'], pathVariable: 'PI_KIT_FREEHAND_PATH' }
  ```

- For the pilot, require a local host opt-in (`PI_KIT_ENABLE_FREEHAND=1`) on macOS or Linux because
  Freehand can run shell commands without confirmation. Document how to start the host with that
  setting and find **Settings → Providers → Local ACP agents**.
  Share the check across [discovery](../../apps/backend/src/agui/acp-providers.controller.ts),
  [thread creation](../../apps/backend/src/threads/threads.service.ts) and
  [each prompt](../../apps/backend/src/agui/acp-agent.ts), including headless requests and warm sessions.
  Omit the preset from discovery when disabled. Keep replay, Stop and deletion usable. The existing
  **Show in New thread** switch only changes menu visibility.
- Keep discovery passive. Resolve the host executable outside the workspace at launch, use fixed arguments
  with `shell: false`, retain the environment allowlist and pass `mcpServers: []`. Freehand can still use
  its own configured servers. Check ACP v1 and session loading on connection. Give actionable errors for
  missing or incompatible installations and missing login. Never accept a command, path or credentials
  from the renderer as launch settings.
- Preserve `RunPolicyScope`, `prepareAcpRun`, project trust and model admission checks. Reject relayed
  prompts, managed hosts and runs requiring Pi sandboxing or policy enforcement. A folder without Pi
  resources can pass [`allowsExternalAgent`](../../apps/backend/src/pi/trust.service.ts) without a prior
  trust decision. Keep the Freehand warning visible even there.

**Exit test** — The first permitted prompt launches exactly `freehand acp` in the final working directory.
An ineligible request cannot start a process or send a prompt to an existing one.

### 2. Make setup and execution risk clear

- Add a Freehand branch to [Providers setup](../../libs/settings/feature-providers/src/lib/providers-section.html).
  Replace the generic npm instructions for this preset with `uv tool install --python 3.12 freehand-ai==0.1.5`,
  `freehand login` and **Check again**. Explain the optional absolute path override and that detection
  checks the executable only. Account, model defaults and project instructions belong to Freehand.
- Have [`AcpProvidersStore`](../../libs/shared/data-access/src/lib/acp-providers.store.ts) distinguish
  an omitted Freehand preset from an eligible host reporting `installed: false`. Offer setup only on
  eligible hosts. Reuse the [sidebar](../../libs/threads/feature-sidebar/src/lib/thread-sidebar.html)
  choice and thread badge for installed, visible agents.
- Show this warning in setup and in the [composer](../../libs/chat/feature-composer/src/lib/composer-toolbar.ts)
  before the first send, with English and German translations. Keep an unsandboxed indicator on later turns.

  > Freehand runs commands as your user without asking. It can access files outside this project, use
  > your credentials and connect to the network. Use it only with trusted work.

  The [upstream security model](https://github.com/microsoft/FreeHand/blob/v0.1.5/docs/security.md)
  provides no per-command approval. A worktree isolates changes only. Freehand may retain plaintext
  sessions after pi-kit history is deleted.
- Keep text-only input for the pilot. Version 0.1.5 exposes no model or mode selector over ACP. Show the
  engine name and avoid promising Inbox approvals, Pi usage figures, attachments or background agents.

**Exit test** — A user can distinguish missing installation from missing login, see the warning before
running a command, start a Freehand thread and return to a separate Pi thread.

### 3. Verify continuity and failure handling

Use the existing foreground `pi` route and [`PiAgentRunner`](../../apps/backend/src/agui/pi-agent-runner.ts).
Store `{ kind: 'acp', agentId: 'freehand' }` with a null Pi session path. The current
[thread schema](../../apps/backend/src/db/migrations/0024_thread_harness.sql) already supports this.
No new route, migration, Python bundle or model provider is planned.

| Scenario | Expected behavior |
|---|---|
| First prompt | Bind the returned private session ID once. Stream text and tool events. Keep one terminal event per run. |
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
3. Repeat the isolated CLI probe on macOS and Linux. In the packaged desktop app, verify a small edit,
   review its diff, cancel a command, restart, continue and delete local history. Use a disposable project
   and test account. Keep paid model calls out of CI.
4. Before widening availability, compare Pi and Freehand on the same bug fix, refactor and long-context
   task with matched models, budgets and clean checkouts. Record tests passed, elapsed time, provider-reported
   cost where available and manual interventions. Require the lifecycle and policy checks to pass on both
   platforms. To roll back, stop active runs, unset the pilot flag and restart the host. Preserve thread
   bindings and transcripts.
