---
title: Server and CLI
sidebar_position: 2
---

# Server and CLI

pi-kit is a server with clients. A **service host** runs the backend and outlives any window; the desktop app, a browser on
the same computer and paired phones are clients of it, and the `pi-kit` command manages it. The desktop installers and the
server installs use the same service-host implementation ([ADR-0036](adr/0036-always-on-service.md)).

```mermaid
flowchart LR
  manager["Service manager\nlaunchd · systemd · Task Scheduler · Run key"]
  subgraph host["Service host (libs/shared/service-host)"]
    watchdog["Service host: starts backend; recovery opt-in"]
    backend["Backend (NestJS)\n127.0.0.1, per-launch token"]
    owner["Owner gateway\nloopback, preferred port 47800"]
    remote["Remote gateway\nbehind Tailscale Serve"]
  end
  desktop["Desktop app (Electron)"]
  cli["pi-kit command"]
  browser["Browser on this computer"]
  phone["Phone, paired instance"]
  manager -->|starts| host
  desktop -->|host channel| host
  cli -->|host channel| host
  browser -->|one-time link, then owner token| owner
  phone --> remote
  watchdog --> backend
```

- **One host per profile.** The profile is the data folder; the host that owns it writes `service.json` there, which says
  where its **host channel** is (a socket, or a named pipe on Windows) and the token a client presents to enter it. A second
  host for the same folder refuses to start.
- **The host's level** says who started it: `login` (the operating system's service), `app` (the desktop app, with the
  service off; it ends with the app) or `serve` (`pi-kit serve`, in a terminal or a container).
- **The desktop app is a client.** It attaches over the host channel, gets the backend's address and token, and answers the
  backend's requests for what only Electron can do. When the service moves (a restart, an update, another install taking
  over), the app restarts onto the next host.
- **A browser** loads the UI through the owner gateway. `pi-kit open --browser` makes a link that can be exchanged once,
  within two minutes, for an owner token. Browser API requests use that token, not the backend's token. Features that need
  Electron, such as the embedded browser, require an attached desktop app.
- **Phones and other instances** reach the remote gateway over the tailnet ([Remote access](remote-access.md)).

## Installs

| Install | Get it | Runs on | Updates |
|---|---|---|---|
| Desktop app | the release's `.dmg`/`.zip` (macOS Intel and Apple Silicon), `.exe` (Windows x64, arm64), `.AppImage` (Linux x64, arm64) | Electron, as Node for the host | the app's updater or silent `pi-kit update` |
| Server archive | the release's `pi-kit-server-<version>-<target>.tar.gz`, `.zip` on Windows, checked against `SHA256SUMS` | its own Node 24 in `runtime/` | `pi-kit update` |
| npm | `npm install -g @soverius-ai/pi-kit` | the platform package's own Node 24; the launcher needs Node 18 or later | `pi-kit update`, which runs npm |

npm installs only the package for the machine, `@soverius-ai/pi-kit-<os>-<arch>` for darwin, linux and win32 on arm64 and
x64. On a server install, `pi-kit desktop install` adds the desktop app of the same version: it downloads it from the
release, checks it against the sha512 the app's updater trusts, installs it for this user and starts it.

### Silent desktop updates from a terminal

After installing the desktop's `pi-kit` command, `pi-kit update --check` checks for a release and `pi-kit update`
installs it silently, including over SSH or a remote terminal. An open desktop uses its native updater without an
installer wizard. If only the background service (or nothing) is running, a detached platform updater owns the work;
stopping the backend must not kill its updater along with a remote terminal. On Linux, the finisher runs in a separate
transient systemd user service, not the backend's control group. This requires an available systemd user manager and
systemd 254 or later; if that launch cannot be confirmed, the update fails without stopping the backend.
Remote access may disconnect briefly. The install path and profile stay the same, and a previously running service is started again afterward.

| Desktop install | Update file and verification | Detached update |
|---|---|---|
| macOS `.dmg`/`.zip` | release ZIP, manifest SHA-512, matching bundle identifier/version and designated code-signing requirement | swap the `.app` at its existing path |
| Linux AppImage | matching architecture's AppImage, manifest SHA-512, ELF/AppImage architecture and version | atomic file replacement, retaining ownership and executable mode |
| Windows NSIS | matching architecture's installer EXE, manifest SHA-512, matching valid Authenticode signer when the installed app is signed | system PowerShell helper runs NSIS `/S`, preserves `/currentuser` or `/allusers` scope and the existing install directory |

macOS and Linux keep a previous copy beside the install (`.previous`, or a unique suffix when that exists). A failed
swap rolls back; failure to restart also attempts to restore and start the previous copy. Restart success requires the
expected install and version with an authenticated, running backend, not just a published host discovery file.
Windows uses NSIS's install
transaction and attempts to restart the service even if the installer fails. It never intentionally terminates a
different pi-kit installation: unrelated or unverifiable running `pi-kit.exe` processes block the update.
Unsigned Windows releases can update an unsigned installation using the verified manifest checksum; no code-signing
identity is claimed. Invalid or mismatched signatures are rejected. This never bypasses macOS signing/notarization.

Detached updater results are in `desktop-update.log` in the platform's log directory (below); Windows also retains
`desktop-update.log.status.json`. If an older running desktop lacks terminal update support, close it and retry or
use its Settings update action. Windows portable executables, a mounted macOS DMG/App Translocation, and unpacked
Linux desktop builds cannot silently replace themselves. Use the installer or the system package manager instead.

**When root or Administrator is needed:** silent means no installer wizard, not bypassing OS permissions. Write/admin
checks fail before downloading or stopping the service, with an actionable error. Windows machine-wide NSIS installs
require an already elevated terminal; remote updates never request UAC. An elevated Windows updater also refuses to
stop a live per-user backend, because restarting it from that token would silently give the backend Administrator
privileges. For a machine-wide update, stop the app/service first, update in an elevated terminal, and start it again
as the normal user. Ordinary per-user updates should run from a normal-user terminal. Linux AppImages need write access to their file
and parent directory; prefer a per-user writable install or have its administrator authorize the update. macOS needs
write access to the app's parent directory; a user Applications folder avoids system-wide permissions. Do not run the
whole desktop/backend as root just to update it, as that changes profile ownership and user-service context.

A macOS boot-start LaunchDaemon additionally requires non-interactive authorization for a restricted restart helper.
The detached updater obtains that authorization **before** stopping the service and keeps the helper until restart,
so no password prompt or expired sudo timestamp can strand the service midway. If it cannot obtain authorization,
it leaves the service running and records the reason. No automatic sudo/UAC elevation or credential storage occurs.

**One machine, several installs.** Installs using the same profile coordinate through its service registration. Version
checks prevent an older install from replacing a newer registered service. On startup, the desktop app checks that
registration and either attaches to the matching host, starts the newer installed app, or updates the registration to
its own newer version.

## The service

| | Starts at sign-in | Starts at boot, with nobody signed in |
|---|---|---|
| macOS | LaunchAgent | LaunchDaemon that runs the host as its owner: `pi-kit service install --level boot` (asks for the password) |
| Linux | systemd user unit | the same unit, with `loginctl enable-linger` |
| Windows | the desktop app: a `Run` key and a windowless supervisor | a server install: a Task Scheduler task (asks for the account password once) |

**Settings › General › Background** in the app does what `pi-kit service install` and `uninstall` do. Automatic backend recovery is **off by default**. Enable it separately with **Settings › General › Backend recovery** or
`pi-kit watchdog enable` (`disable` turns it off; `status` reports it). The choice is persisted in `<dataDir>/watchdog.json`.
Only with this opt-in does the host restart its backend after a crash or failed health checks; launchd, systemd and the Windows supervisor restart the host. Turning the background service off
makes the host follow the desktop app's lifetime instead. Explicit update restarts still work with automatic recovery off.

Boot startup does not bypass disk encryption, suspend, network policy, or credential-store locks. A macOS LaunchDaemon
runs as the owning user, but the login keychain may be locked before sign-in. Linux boot startup requires lingering;
Windows server registration requires an account password for Task Scheduler.

## A server, step by step

```bash
npm install -g @soverius-ai/pi-kit   # or unpack a server archive and run its bin/pi-kit
pi-kit service install               # start the backend at sign-in, and now
pi-kit login                         # sign in to a model provider
pi-kit open --browser                # open the UI in this computer's browser
pi-kit remote enable                 # publish it on your tailnet
pi-kit pair                          # pair a phone
```

Over SSH, `pi-kit open --browser` prints the one-time link and an `ssh -L` command for reaching it from your own computer.
The owner gateway binds to loopback; it is not a public HTTP listener. For phone access, use the separately authenticated
Tailscale gateway described in [Remote access](remote-access.md).

## Commands

`pi-kit --help` prints all of them.

| Command | What it does |
|---|---|
| `pi-kit service status` | whether the service is installed and running; exit code 3 when it is not; `--json` for scripts |
| `pi-kit service install` | start the backend at sign-in, and now; `--level boot` on macOS: at boot |
| `pi-kit service uninstall` | stop it and no longer start it |
| `pi-kit service start`, `stop`, `restart` | start, stop or restart it |
| `pi-kit service logs` | the end of `service.log`, and where the logs are |
| `pi-kit serve` | run the host in this terminal, for a container or another supervisor |
| `pi-kit update [--check]` | update this install: server archives are checked and swapped in place, npm uses npm, installed desktops use native or detached silent platform updates |
| `pi-kit login [<provider>]` | sign in to a model provider (`--api-key` or `--oauth` where it offers both) |
| `pi-kit login <provider> --region <region> --api-key` | choose a supported regional provider connection and securely prompt for its key; unsupported regions are rejected |
| `pi-kit login --local <url>` | add a local model server (llama.cpp, llama-swap, Ollama, any OpenAI-compatible one) |
| `pi-kit logout <provider>` | remove a provider's stored sign-in |
| `pi-kit model [<provider>/<id>]` | show or set the default model for new threads |
| `pi-kit open` | start the installed app, or open the browser with a one-time link; `--browser` for the browser; `--revoke` signs every browser out |
| `pi-kit desktop install` | download, check, install and start the desktop app of this server's version |
| `pi-kit remote status`, `enable [--port N]`, `disable` | publish pi-kit on your tailnet with Tailscale Serve |
| `pi-kit pair` | a pairing link and QR code for a phone |
| `pi-kit devices` | paired devices and waiting requests; `approve`, `reject`, `revoke` |
| `pi-kit peers` | this instance, its paired instances and waiting requests; `invite`, `connect`, `approve`, `reject`, `unpair` |
| `pi-kit peers key-file --yes` | seal the instance key with an owner-only file, for a machine without a keychain |
| `pi-kit rooms`, `on`, `off` | whether rooms are on, and the rooms here with what waits for you; turn rooms on or off |
| `pi-kit rooms start <folder> --title <t>` | start a room in a git repository on this computer; `--playbook <name>`, `--summary <text>` |
| `pi-kit rooms show <room>` | its playbook, stage and triggers, what waits for you and its last runs; `--json` for scripts |
| `pi-kit rooms runs <room> [<number>]` | its runs, or one run with every step, its call and its output |
| `pi-kit rooms say <room> <text>` | message the lead; `--post` only posts |
| `pi-kit rooms approve`, `discard <room> <id>` | decide a draft, a stage, a playbook change or a task |
| `pi-kit rooms answer <room> <id> <answer>` | answer what the lead or a worker asks |
| `pi-kit rooms fire <room> <trigger>` | run a playbook trigger now; `--dry` only shows what it would bring |
| `pi-kit rooms pause`, `resume`, `playbook`, `rename`, `archive <room>` | pause or resume what wakes the lead, change the playbook, rename or archive the room |
| `pi-kit rooms watch <room>` | follow the room until Ctrl+C |

### Add model providers from the CLI

`login` works with any provider advertised by the running backend, not just Qwen:

```bash
pi-kit login                              # choose a provider interactively
pi-kit login openai --api-key
pi-kit login anthropic --api-key
pi-kit login google --api-key
pi-kit login openrouter --api-key
pi-kit login github-copilot --oauth
pi-kit login minimax --region cn --api-key
```

Keys are entered at a masked terminal prompt, never as command arguments. Do not append a key after
`--api-key`: it chooses the sign-in method, not a value. The CLI uses the same credential storage and
provider sign-in flow as Settings, including browser/device authorization where supported.

`--region` selects an existing regional connection; it does not invent a URL or change the backend's
cloud environment. Qwen Token Plan (the `qwen` alias defaults to Individual), MiniMax, Moonshot AI, and
Z.AI coding connections support `international`/`global` or `china`/`cn`. The `xiaomi-token-plan` alias
requires `china`, `singapore` (`sgp`/`ap-southeast-1`), or `amsterdam` (`ams`). Qwen Team remains a
separate plan: use `qwen-token-plan` rather than `qwen`.

Alibaba Cloud's `bl config agent --region ap-southeast-1` is not assumed to be equivalent to the SDK's
Qwen international endpoint. That region is therefore not accepted for Qwen. Available regions depend on the provider. An unsupported region or a regional
connection missing from the backend is an error, before sign-in begins. You can also use the exact
regional provider ID without `--region`.

## Where things are

| | macOS | Linux | Windows |
|---|---|---|---|
| Profile (data folder) | `~/Library/Application Support/pi-kit` | `~/.config/pi-kit` | `%APPDATA%\pi-kit` |
| Logs | `~/Library/Logs/pi-kit` | `~/.config/pi-kit/logs` | `%APPDATA%\pi-kit\logs` |

`PI_KIT_DATA_DIR` points a command or a host at another profile. In the logs, `service.log` is the host,
`backend.log` the backend, `main.log` the desktop app, `supervisor.log` the Windows supervisor and `update.log` the
updates. Detached desktop updates write their result to `desktop-update.log`.
