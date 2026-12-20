---
title: Remote access
---

# Remote access

A phone can use pi-kit, and paired pi-kit instances can access each other's projects, over the owner's
[Tailscale](https://tailscale.com) network. The service host publishes a private HTTPS endpoint through Tailscale Serve.
Tailnet membership alone is not enough: the owner must also approve each device or instance in pi-kit.

pi-kit operates no application relay or account service for this feature. Tailscale supplies network identity, connectivity,
and TLS; a Tailscale account and a connected tailnet are required. pi-kit does not enable public internet access through
Funnel ([ADR-0035](adr/0035-remote-access-over-the-tailnet.md)). `remote.pi-kit.dev` is a separate static
[setup guide](remote-onboarding-site.md), not the remote application.

[pi-kit Cloud](remote-control-architecture.md) is a separate, optional way to reach a computer: team members sign in and
open enrolled computers through a relay. A computer can use both at once.

## Connect an existing computer to Cloud

As a team owner, choose **Set up a computer** in Cloud. For another computer, open **Account and workspace → Connect a computer**. Choose how to connect. Cloud suggests an unused computer name that you can edit.

- **Desktop**. Copy your setup code in Cloud. In pi-kit Desktop, choose **Connect to pi-kit Cloud** on the welcome screen or open **Settings → Remote access → pi-kit Cloud → Connect**. Paste the code or setup link. If Cloud is open on your phone, choose **Scan QR code** in Desktop and point the computer’s camera at the phone. Check the Cloud address, then choose **Connect**.
- **Terminal or SSH (CLI)**. Run the install command on the computer. When the terminal asks for a setup code, copy it from Cloud and paste it at the prompt. If the CLI is already running, expand the existing CLI instructions for the direct connection command. On Linux without a systemd user session, keep the terminal open while you use the computer.
- **Docker**. Start Docker on the computer, run the command shown in Cloud and paste the setup code when prompted.

Keep the code private. If you refresh the same browser tab, Cloud keeps waiting for the computer. You can still use a code you copied before refreshing, or choose **Get a new code** to replace it.

Return to Cloud when the computer is online. Choose **Continue** to select your AI. Choose **Start fresh**, **Import from GitHub**, or a folder already approved for Cloud. Choose **Start chat** to begin with the suggested title, or open **Name this chat** to enter your own. You can also finish setup later from Fleet.

Connecting does not restart the backend: running threads keep running, and the team's policy applies as soon as Cloud delivers it. Disconnecting does not restart it either; a run that is in flight finishes, and Rooms and the attendant return to your own settings. Direct access over Tailscale keeps working while the computer is linked, with the devices and instances the owner approved. A team owner can turn on **Require Cloud sign-in for remote access** under **Team settings → Host settings**; direct pairing is then suspended on the team's computers, including for previously approved devices, until the owner turns it off or the computer is disconnected from Cloud. Local desktop access can continue under the saved team policy when Cloud is unavailable. Keep pi-kit or its background service running to keep the computer available in Fleet. You can disconnect from the same settings tab and reconnect with a new code. A terminal on the computer can use `pi-kit remote cloud connect --url https://cloud.pi-kit.dev` and paste the code at the prompt.

Open the connected workspace from Fleet. Use **Add project** to create an empty project or clone a repository. Use **Providers** to connect ChatGPT or a Qwen Token Plan on that host and choose a default model. Team provider restrictions still apply.

### Rooms in the Cloud workbench

Enable **Rooms** on the connected computer and open that computer from Fleet as a team owner. Choose **Rooms** in the sidebar to see rooms hosted there. You can create a room, chat with its lead, review pending questions and check scheduled work. Changes require control of the computer. Manage paired computers, linked folders, messaging connections and sandbox settings on the host. A queued Cloud message interrupted by a host restart needs review. Retry it from the Cloud workbench to supply the current team policy.

### Approve a read for one room

In the room’s side panel, open **Room permissions → Settings** on the host or in the owner’s Cloud workbench. Choose an **App or tool** and enter its **Exact action name**. For a connected app, select **Review action** and check the description and input fields. Select **Allow in this room** to save the permission before the first run.

- For a **global MCP server**, enter the tool name without the `mcp__<server>__` prefix. Rooms checks the server’s read-only annotations on every call. A connection restricted to reads can cover missing annotations. An explicit write or destructive hint always requires a separate decision. Reconnect older read-only apps if Rooms cannot verify the connection. Consultants may use eligible global MCP reads only.
- For a **Pi extension** installed for your user, enter its exact read-only tool name. Project extensions and tools that dispatch to other tools cannot inherit this permission.
- For a **connected app** that shares an MCP tool with other operations, approve each action separately. A saved permission covers different arguments, including future search queries.

For example, choose **Composio · Gmail** using your existing Composio Connect sign-in. Review and approve `GMAIL_FETCH_EMAILS` to search mail. If the run also retrieves individual messages or threads, repeat for `GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID` or `GMAIL_FETCH_MESSAGE_BY_THREAD_ID` as needed. No project API key is required. Rooms calls `COMPOSIO_GET_TOOL_SCHEMAS` with operation names to review and recheck them. This lookup does not read your mail.

**Only approve operations you trust to read data.** Composio Connect provides the operation schema without a read-only guarantee. Rooms checks the schema and the active account using your existing login. It needs one active account for each app in the request. The host supplies that account on each operation. A caller-supplied account cannot use the saved permission. Review the operation again after its account, description or schema changes. Older approvals without an account binding also need a fresh review.

Rooms checks every item before dispatching a shared tool such as `COMPOSIO_MULTI_EXECUTE_TOOL`. Each item must be approved and `sync_response_to_workbench` must be `false`. A mixed batch that needs approval sends nothing. Earlier independent calls in the same turn may have completed.

- **Allow in this room** grants the room lead access to one eligible operation, including future arguments. **Revoke** removes the grant. During chat, **Allow once** applies to the current request and **Always allow in this room** saves an eligible operation. **Don’t allow** skips the call.
- **Block** prevents the lead and room playbooks from calling the named operation through the selected tool, even with a one-time decision. Playbooks have separate grants. A block inside a shared tool prevents playbooks from calling that entire tool because they cannot inspect its live schema. If the host cannot inspect a batch that might contain a blocked operation, it blocks the batch. **Unblock** removes the restriction and grants no permission.
- **Scheduled runs and polls** run on the host under its current settings, including schedules created in Cloud. They stop for review when they need an answer. The room remains available. Saving a permission does not restart a stopped run. Check for earlier effects before choosing **Retry after review**, which repeats the request from the start.

Permissions survive restarts and apply only to this room’s lead. Sandbox, connection and team restrictions still apply.

## How it works

```mermaid
flowchart LR
  phone["Phone browser or Home Screen app"]
  peer["Another pi-kit (a paired instance)"]
  subgraph tailnet["The user's tailnet"]
    serve["Tailscale Serve\nhttps://computer.tailnet.ts.net:8443\nTLS termination"]
  end
  subgraph desktop["This computer"]
    gateway["Remote gateway (service host)\n127.0.0.1, random port\npairing, device cookies, route allowlist"]
    backend["Backend (NestJS)\n127.0.0.1, per-launch token"]
    gateway -->|"reviewed routes, backend token added privately"| backend
  end
  phone -->|"cookie + CSRF nonce"| serve
  peer -->|"signed peer session"| serve
  serve --> gateway
```

1. **Publication is explicit.** Nothing listens until the owner turns on **Settings › Remote access** and chooses a port (on a server: `pi-kit remote enable`). The service host then opens a gateway on a random loopback port and runs `tailscale serve --https=<port> http://127.0.0.1:<gateway port>` in the foreground. Tailscale terminates TLS with the computer's own `*.ts.net` certificate; the gateway sees plain HTTP from the Serve process on loopback only.
2. **The backend stays private.** It listens on loopback with a per-launch bearer token ([ADR-0007](adr/0007-local-security.md)). The remote gateway authenticates each caller and adds the backend token to upstream requests. Remote browsers receive the gateway address and device credentials, not the backend's address or token. The attached desktop app and authorized local CLI also use the backend endpoint; it is not exclusive to the remote gateway.
3. **Devices are approved by the owner.** A phone pairs once with a short-lived code and a six-digit confirmation that must match on both screens. From then on it holds an `HttpOnly` session cookie and fetches a CSRF nonce per page load; both are required on every API call. Approvals are stored in the profile's database and last until the owner revokes them.
4. **Only reviewed routes go through.** The gateway forwards a request only when its path and method are on the allowlist generated from the API contract: routes a controller marks `@Remote()` become `x-remote` in the OpenAPI document and from there the list in `libs/shared/protocol`. Everything administrative, every HTML document and the embedded browser, MCP apps and sandbox routes stay desktop-only.
5. **Instances pair with each other the same way**, with keys instead of cookies. Two computers exchange an invitation, both owners approve the same confirmation code, and from then on each may open short sessions on the other, signed with an Ed25519 key the service host keeps sealed: in the OS keychain, or on a machine without one in an owner-only file (`pi-kit peers key-file --yes`). A phone approved at one computer may use that computer's paired peers through it.

## Connect a phone

1. Install Tailscale on the computer and the phone, sign both into the same tailnet and connect them. Enable HTTPS certificates for the tailnet once in the Tailscale admin console; the setup card in pi-kit links to it and tells the two apart: certificates still missing versus a status check that failed.
2. On the computer open **Settings › Remote access**, choose the **HTTPS port** (default `8443`; port `443` gives a clean address without a suffix) and click **Enable remote access**. The card shows `https://<computer>.<tailnet>.ts.net:<port>` once Serve confirms the mapping.
3. Click **Pair device** and scan the QR code with the phone's camera, or open the address ending in `/phone` on the phone and type the code. Scanning only fills in the code; nothing is requested without the user's tap.
4. On the phone choose **Request access**. Compare the six-digit code with the request shown on the desktop and approve it there. The phone then opens the normal application at the private address.
5. Bookmark the address or add it to the Home Screen. The desktop can revoke each device at any time or disable remote access entirely; disabling disconnects every stream but keeps the approvals for the next time.

On a server without the desktop app, `pi-kit remote enable`, `pi-kit pair` and `pi-kit devices approve <request>` do the same
([Server and CLI](server.md)).

The computer must be awake, with the service host, backend, and Tailscale running. An installed background service keeps
remote access available without an open desktop app; without that service, closing the app stops its host. Boot and
sign-in behavior depends on the platform and installation ([Server and CLI](server.md)). The phone must be connected to
Tailscale; sharing Wi-Fi is not enough, and tailnet policy must allow the chosen HTTPS port.

### On the Home Screen

In Safari, open the paired address, then **Share › Add to Home Screen** with **Open as Web App** on. The manifest has a stable `/` identity and `standalone` display, so the installed app launches straight into pi-kit. iOS may give the installed app its own cookie jar: if its first launch asks for pairing, pair it once more with a fresh code; that is a second device session, not a lost approval. Changing the HTTPS port changes the saved origin, so the Home Screen entry has to be added again.

There is no offline cache of conversations, files or pairing pages, on purpose: revocation on the desktop must take effect immediately, and the computer has to be reachable anyway.

### What a phone can do

Chat in existing and new threads, answer questions and approvals, pick models, browse files, review and edit changes, use the terminal and dictate with a configured voice model. Installing providers or models, credentials, app updates, trusting projects, computer use, mobile devices and other machine-level settings stay on the desktop, and Settings on a phone does not list those sections at all; configure providers and voice models there first. This is trusted remote control of the owner's agent, files and shell. It is not a way to share an agent with someone else: tailnet membership alone grants nothing, and there is no per-user isolation behind an approved device.

When the computer shares its [mobile devices](mobile-devices.md), a phone can also watch and operate its simulators and emulators from Artifacts.

## Environments and paired instances

An **environment** is one pi-kit instance: a stable UUID created on first start and a display name the owner can edit in **Settings › Environment**. Names are labels for people and never routing keys. The model is environment → project → thread:

- A project belongs to exactly one environment, with its folder, trust, settings and worktrees there.
- A thread inherits its project's environment for good. Opening another environment's project never retargets running work and never copies transcripts or files.
- With a single environment nothing changes: no naming step, no key, no switch in the sidebar.

```mermaid
sequenceDiagram
  participant A as Instance A (inviter)
  participant B as Instance B (joiner)
  A->>A: Invite: one-time secret, five minutes
  A-->>B: invitation text (copied by the owner)
  B->>A: pair request, signed with B's key
  A->>A: pending request with a confirmation code
  B->>A: poll status, signed
  A-->>B: the same confirmation code
  Note over A,B: both owners compare the code and approve
  A-->>B: receipt bound to both identities and relay rights
  B->>A: acknowledgement
  Note over A,B: both store a directional grant and sessions may open either way
```

Pairing is reciprocal and explicit. On the inviting computer, **Settings › Environment › Paired instances › Invite** produces an invitation that is valid for five minutes; the other owner pastes it under **Connect**. Each side signs every step with its instance key and checks the other's published identity (UUID, origin and key fingerprint) against what it pinned at pairing, so a replaced key or a moved origin means pairing again, never a silent reconnect. Both owners see and approve the same six-digit code, and each chooses whether its approved phones may relay through this pair. Unpairing takes effect locally at once and notifies the peer when it is reachable; a pair that was revoked cannot be reactivated without a new invitation.

Once paired, the sidebar's environment switch at the bottom lists both instances and the projects each knows. Choosing a project of the other instance reloads the workbench against it: the entry instance proxies the reviewed API to its peer over a short-lived signed session, the peer checks every request again, and the current environment is shown on the switch and in the Settings header so it is always clear whose files are being edited. Composer text that would be lost by a switch is confirmed first.

A phone follows the same rule one hop deep: a device approved at instance A may use A's directly paired peers through A, when A's owner allowed relaying for that pair. It never reaches a peer of a peer, and it never talks to the peer directly.

An instance that shares its [mobile devices](mobile-devices.md) offers them to its paired instances the same way: open one of its projects and its simulators and emulators appear in Artifacts.

## Security model

- **Pairing code**: 12 random Base32 characters, five-minute expiry, consumed once. It travels in the URL fragment, is removed from the address bar immediately and is submitted only when the user requests access.
- **Pending request**: its own high-entropy `HttpOnly` cookie, two-minute expiry, a six-digit confirmation code and explicit desktop approval. Approval is never inferred from Tailscale identity headers.
- **Approved device**: a fresh random session cookie of which only the SHA-256 hash is stored, `__Host-`, `Secure`, `HttpOnly`, `SameSite=Strict`, with a renewable browser lifetime of up to 400 days; the approval itself has no cutoff. API calls also need the device's CSRF nonce.
- **Limits**: twenty pending requests and twenty devices, rate-limited pairing attempts and status polls, bounded bodies. Revocation, expiry and disabling abort every stream of that device.
- **Host and origin**: the gateway accepts loopback connections only, requires the exact public `Host`, and requires the public `Origin` on every mutating request.
- **Upstream**: a literal loopback HTTP URL. Browser cookies, authorization and forwarding headers are stripped, the backend token is added privately, and upstream cookies, CORS headers, redirects and executable document types are blocked on the way back.
- **Static files**: realpath-confined to the packaged renderer. No traversal, no symlinks outside the root, no source maps, no hidden paths, no arbitrary HTML.
- **Content Security Policy**: scripts and connections from the same origin only, no framing or object embedding; the only page that may use the camera is the unauthenticated pairing page.
- **Instance keys**: one Ed25519 key per profile, generated when pairing first needs it. The host seals the private key with AES-256-GCM under a wrapping key in the OS credential store. `pi-kit peers key-file --yes` explicitly selects an owner-only wrapping-key file beside the profile for machines without a usable credential store. Existing keys sealed by Electron `safeStorage` can be opened through an attached desktop and migrated to host sealing; desktop sealing remains a fallback when host sealing is unavailable. Proofs are JWTs with a 30-second lifetime bound to the peer, purpose, nonce, and pair identities. An unavailable key blocks pairing rather than silently creating a replacement. The file option relies on local filesystem access controls; it is not keychain-equivalent protection.

## Tailscale lifecycle

The service host finds an installed Tailscale CLI, including the one inside the macOS app bundle, and calls it with argument arrays, never through a shell. Every subprocess gets `TAILSCALE_BE_CLI=1` in its own copied environment, because the bundled executable otherwise starts in GUI mode when launched from Finder without a shell's `SHLVL`; nothing in the user's environment or Tailscale configuration changes.

Opening Settings reads status; it does not enable publication. To publish, the host checks the chosen port, starts the
foreground `tailscale serve` process, and verifies that the HTTPS mapping points at its gateway before reporting ready.
It does not run `up`, `down`, `funnel`, `reset`, or a persistent `--bg` session. Disabling remote access or stopping the host
ends the Serve process and closes the gateway without disconnecting the VPN. Closing the desktop app alone does not
stop publication when the background service is running. If Tailscale retains a mapping after shutdown, pi-kit reports
it for manual review instead of deleting a listener it might not own. Enablement and the port are saved per profile;
a host restart attempts to restore access only when it was previously enabled.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "Setup needed" with an HTTPS link | The tailnet has no HTTPS certificates yet. Enable them in the admin console (an admin may need to approve), then **Check again**. |
| "Tailscale opened in app mode" | The CLI answered as the GUI. This is a pi-kit integration issue, not missing approval; report it with the Tailscale version from the details. |
| Port already configured | Something else, perhaps Funnel, uses the port in Serve. Pick another port or remove that mapping in Tailscale; pi-kit never overwrites it. |
| Retained mapping after stop | Serve kept the previous session. Review and remove exactly that mapping in Tailscale before starting again. |
| Phone shows the pairing page again | The session cookie is gone (site data cleared, a reinstalled Home Screen app) or the device was revoked. Pair again. |
| The other environment shows "offline" | Its computer is asleep, its remote access is off, or its key or origin changed. Nothing is redirected elsewhere; wake it or pair again. |
| Instance key unavailable | The OS keychain could not unseal the key. Unlock it or restore the key; pi-kit does not create a replacement identity. |

## Validation

- `libs/shared/service-host/src/*.spec.ts` covers the gateway, device authentication, route policy, static-file confinement, streaming, revocation, Tailscale lifecycle, and key sealing. Desktop tests cover Electron IPC and setup integration.
- Backend tests pair two in-memory instances through every step, including restarts, offline peers, replaced keys and unpairing from either side.
- Renderer tests cover the phone transport, the settings sections and the environment switch.
- `e2e/remote-access.desktop.e2e.mjs` drives a real iPhone-sized Electron browser through pairing and use against the production frontend and an isolated backend behind a loopback TLS proxy; `e2e/instances.desktop.e2e.mjs` pairs two isolated instances the same way and checks relayed reads and revocation.
- `e2e/mobile-devices.desktop.e2e.mjs` pairs two isolated instances and a phone-sized browser the same way and shares a simulator with both ([Mobile devices](mobile-devices.md)). It needs a Mac and runs only when `PI_KIT_MOBILE_DEVICES_E2E_UDID` names an iOS Simulator that is shut down; it downloads the device runtime.
- `node e2e/support/tailnet-pair-fixture.mjs 8444,8445` publishes two isolated instances through the connected Tailscale for manual testing on a real device and writes their addresses and a control endpoint to `tmp/tailnet-fixture/state.json`. `e2e/support/phone-preview-server.ts` does the same for one instance without a tailnet.

```sh
pnpm exec nx run-many -t build -p renderer,backend
node --test e2e/remote-access.desktop.e2e.mjs e2e/instances.desktop.e2e.mjs
```

## References

- https://tailscale.com/kb/1312/serve
- https://tailscale.com/kb/1153/enabling-https
- https://tailscale.com/kb/1065/macos-variants
- https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go
