---
title: Server and CLI
sidebar_position: 2
---

# Server and CLI

pi-kit is a server with clients. A **service host** runs the backend and outlives any window; the desktop app, a browser on
the same computer, paired phones and `pi-kit console` are clients. The desktop installers and the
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
  cli -->|console · AG-UI and REST| backend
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
| Server archive | the release's `pi-kit-server-<version>-<target>.tar.gz`, `.zip` on Windows, checked against `SHA256SUMS` | its own Node 26 LTS in `runtime/` | `pi-kit update` |
| npm | `npm install -g @soverius-ai/pi-kit` | the platform package's own Node 26 LTS; the launcher needs Node 18 or later | `pi-kit update`, which runs npm |

Linux server installs need `libatomic.so.1` (the `libatomic1` package on Debian and Ubuntu).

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
| `pi-kit console --machine <name-or-id>` | choose a project and thread on a paired machine |
| `pi-kit console [folder]` | start a coding thread in the current folder or a chosen project |
| `pi-kit console --list`, `pi-kit console --resume <id>` | find a thread or join it in the terminal |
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

### Code in a terminal

With the service or desktop running and a model configured, open an interactive terminal on that computer.
Over SSH, run the command on the host that owns the project.

```sh
pi-kit console .
pi-kit console --list
pi-kit console --continue
pi-kit console --tui-mode regular
pi-kit console --resume <thread-id>
pi-kit peers
pi-kit console --machine Studio
pi-kit console --machine Studio --list
pi-kit console --machine Studio --resume <thread-id>
pi-kit console --machine Studio /home/me/project
pi-kit console --machine cloud:Studio --list
pi-kit console --machine cloud:Studio --resume <thread-id>
```

Use `--continue` or `-c` to reopen the most recent unarchived thread in this project. With a remote
machine the choice spans its projects. Fullscreen mode virtualizes the transcript. Choose
`--tui-mode regular` for native scrollback, which renders the entire history. Inline images depend
on the terminal's graphics support. Use `/debug` to inspect the mode, connection and image protocol.

**Resume or switch threads without leaving the terminal.** Press Ctrl+R or use `/resume` or
`/switch` to see the active machine's unarchived threads across projects. Type to filter by name,
folder, activity or short ID. Use the arrow keys and Enter to open one. Esc cancels. Use
`/resume <id>` or `/switch <id>` for a full ID or a unique prefix. The current thread has a dot.
If another client deletes it, Ctrl+R still works. Use `/new` to start fresh in this project and
`/name <title>` to make the new thread easy to find.

Use **Alt+P** or `/palette` to search commands and their shortcuts. **Ctrl+P** still cycles models.
Each thread you open gets a tab for the lifetime of the console. Use `/tabs`, `/tabs 2`,
**Ctrl+Tab** and **Ctrl+Shift+Tab** to switch, **Alt+W** to close the active tab, and **Alt+R** to reopen
the last closed tab. The same actions are available as `/tabs prev|next|close|reopen`. Closing
a tab leaves the thread and its agent on the service.

In the resume picker, Ctrl+S changes the sort order, Ctrl+N toggles named threads, Ctrl+E renames
and Ctrl+X asks before deleting. Recent idle tabs retain up to eight replay checkpoints in memory,
scoped by machine, workspace, engine and thread. Inactive checkpoints expire after 15 minutes.
Use `/tree raw` to inspect session entries, `/tree <text>` to match files, tools, labels, models or
turn numbers, and `/tree active|forks|labels|users|tools|no-tools` to filter turns.

Press **Alt+S** to stash draft text. Attachments stay in the composer. Use `/stash save <prompt>`,
`/stash`, `/stash pop [number]` or `/stash drop <number>` in either client. Stashes stay in that
client’s memory for the current thread until exit.

Use `/machine` to see the local service and its directly paired machines. Select a machine, project and
thread with the arrow keys and Enter. Esc cancels the picker. Use `/machine Studio` to skip the machine
list or `/machine local` to return. Names are case insensitive. If names overlap, use the full ID from
`pi-kit peers`. A remote folder argument must be an absolute path on that machine.

The header shows where commands run. Switching detaches from the old thread and leaves its agent running.
Use Ctrl+R to switch while writing. The console keeps text, attachments, staged reviews, engine options
and branch selections in memory per machine and thread until you quit. Finish shell commands before
switching. On a remote thread, use `@path`
for files in the remote project. Dropped images are read on the computer running the terminal and sent
to the selected machine with your message.

The desktop and console share the same thread. Enter sends a prompt, or steers a running turn.
Use `/follow <text>` for a message that should wait until the turn ends. Use `@path` to include a project file.
Use `@src/main.ts#20-45` to include only lines 20 through 45, or `@src/main.ts#20` for one line.
If pi-kit asks about project trust, review the listed resources. Only use `/trust once` if you want to allow the
project's code to run until the service restarts. You can continue without trusting it.

- `/inbox` shows active and unread threads on local and paired machines. `/project` selects a project
  or changes its sidebar visibility or agent preferences. Use `/pin`, `/archive`, `/archived`,
  `/unarchive` and `/delete` to organize threads. Deleting a thread leaves its worktree on disk.
- Use `/model` to list models, `/model provider/id` to switch, `/thinking high` to set effort, and `/stats` to see usage.
- Ctrl+L opens the model picker. Ctrl+P cycles models and Shift+Tab cycles effort. Use `/scoped-models`
  to change pinned models locally. `/session`, `/context` and `/cost` show session details, context and usage.
- Use `/tools` (Ctrl+O) to expand tool output and `/reasoning` (Ctrl+T) to toggle thinking.
  Use `/verbosity compact` to group adjacent tool calls, `/verbosity normal` to restore the usual
  transcript, or `/verbosity full` to expand output. `/compact [instructions]` shortens context. `/reload` refreshes session resources.
- `/search <words>` finds transcript entries. `/feedback` rates a response. `/edit` loads an earlier
  prompt to edit and branch. `/regenerate last` reruns the last prompt as a branch after confirmation.
  `/clear` cancels a staged branch. `/turns` jumps within the transcript. `/tree` navigates saved branches, including a summary option.
  Select a branch point to fold or unfold its descendants. Use `/copy select` to copy a particular message.
  `/fork` picks a turn, `/fork current` forks the full history and `/clone` duplicates the session.
- Alt+Enter queues a follow-up. Use `/queue` to edit, remove, promote, merge or clear messages.
  After a successful stop, undelivered queued text returns to the draft. Check attachments before resending.
  Alt+Up opens the edit picker. Editing takes the message out of the queue and puts its text in the composer.
- `/skills` selects skills and templates. Use `/skills pin <name>` to toggle a saved chip for this thread. `/actions` inserts a registered composer action.
  Unknown or disabled commands stay out of the model. Use `/literal <text>` for a literal slash command.
- Ctrl+G opens `$VISUAL` or `$EDITOR` for the draft. Ctrl+X copies the last assistant reply. Ctrl+V or
  `/paste` stages a PNG where the clipboard is available. See `/hotkeys` for bindings. For example,
  `PI_KIT_CONSOLE_KEYS='{"ctrl+y":"/resume"}'` adds another shortcut to the thread picker.
- Use `!command` to run a shell command in the project. Use `!!command` to keep its output out of model context.
- Reply to a question with `/answer yes`, `/answer no`, `/answer 2` or `/answer <text>`, as prompted. Use `/cancel` to dismiss it.
  While a question is pending, inspect changes with `/diff`, `/changes`, `/files` or `/review`. Use `/stats` to check the model and effort.
- Use `/stop` to interrupt work. Use `/quit` to leave an agent run going. An interactive shell command ends on disconnect.
- Use `/sync` to refresh a thread or `/help` for shortcuts. Use `/keys ctrl+y /changes` to save a shortcut or `/keys reset` to reset bindings. Environment overrides take precedence.
- Drop project text files or PNG, JPEG, GIF and WebP images into the terminal. Check the attachment list before sending.
  Use `/detach <number>` to remove one, `/clear` to remove them all or `/attach <path>` if the terminal sends plain text. A standalone absolute path followed by
  Enter also stages a file. Use `/literal <path>` to send just the path as text. Over SSH, paths must exist on the host. Text files use the service's project references
  (up to 256 KiB each). Images travel as AG-UI image parts (up to 10 MiB each). Use a model with vision support.
- Page Up, Page Down and the mouse wheel scroll the transcript. Ctrl+End resumes following new output.
  The terminal only formats messages in the current viewport. The full message history stays in the client.

### Review work and manage the session

- `/btw <question>` asks the selected Pi model a side question using recent conversation text.
  The answer opens separately and stays out of the thread. The model cannot run tools in this request.
  **Enter** copies the answer in the terminal. **Esc** dismisses it.
- `/side new <question>` saves a separate conversation on the owning service. Use `/side` to
  list conversations, `/side <id>` to read one, and `/side <id> <question>` to continue.
  Explicit `@path` references supply file context. Side conversations have no tools by default.
  In a local Pi session with read access, `/side tools new <question>` or `/side tools <id> <question>`
  asks for permission to search project paths and read indexed text files for that question.
  Use `/side tools` to choose a conversation first.
  The selected model can receive those files. Shell commands and edits are unavailable. Use
  `/side send <id>` to confirm staging the latest answer in the main draft, then review it before sending.
  `/side delete <id>` asks before deleting. Each thread supports 12 conversations with 32 answers each.
  These commands work in both clients on Pi threads with access to side questions.
- `/undo` (**Alt+Z**) previews the latest turn. Confirm to return to its parent and put the prompt
  text in the composer. `/redo` (**Alt+Shift+Z**) restores the turn. Redo is kept in memory on the service
  while the branch stays compatible. Review the file list before confirming. Only successful Pi
  edit and write calls with matching Git snapshots are eligible. Shell changes and unrelated files
  stay in place. The service refuses staged or subsequently changed files and ambiguous multi-prompt
  file snapshots. Without a matching snapshot the confirmation offers conversation history only.
  These commands and `/btw` also work in the desktop Pi composer.
- `/files` browses the workspace. `/files <query>` searches paths. Select a file to preview it,
  reference it or see its diff. Local and paired projects support creation, rename and deletion. Local projects also offer editor, reveal
  and Git initialization actions. Use `/conflicts` to inspect file leases and other threads sharing a workspace.
  `/changes` shows this thread's changes. `/changes worktree` shows
  all local changes. Staging in that view stages the whole worktree.
  `/changes outcome` supports comments on the thread’s commits. Read-only sources include
  `/changes last` for the latest attributable Pi turn and `/changes base <branch>`
  for commits from a local branch’s merge base to HEAD. Use `/changes combined <branch>` to compare
  the merge base with the current working tree, including untracked files. The desktop review toolbar
  offers both comparisons. The viewer shows other threads’ active file leases and current hunk labels for scored outcomes.
- Open `/changes` or `/changes worktree path/to/file`. The left column shows the old file and the
  right column shows the new one. Use the arrow keys or click to select a line and **Enter** to
  comment. **v** marks one end of a range. Move to the other end on the same side and press
  **Enter**. Save with **Enter**, or cancel the editor with **Esc**. Select the last line to edit
  a comment with **e**. Use **E** for a multiline comment in the external editor or **?** for case-sensitive search. Press **r** to attach the pending review. Use **/** to search, **n** and
  **N** to move between matches, and **[** and **]** to pan. **Tab** toggles the single-side view.
  Narrow terminals show one side at a time. Use left and right to switch. Staging and reverting
  require confirmation.
- `/diff` opens the last selected scope in this workspace, initially the working tree. In a diff, **d** switches source, **f** focuses
  the file tree and **b** toggles the sidebar. Use **<** and **>** for files, **{** and **}** for
  hunks, **u** for unified view and **w** for line wrapping. Enter on a directory folds its file list.
  **g** toggles all-file mode. The selected patch and its neighbors load on demand. In this mode
  search continues into other files. **Esc** cancels a scan. **c** collapses reviewed patches.
  Collapse works in single-file and all-file views. **U** jumps to the next unreviewed patch. **M** marks the current patch and advances.
  The open viewer refreshes loaded patches and saved comments periodically. **R** refreshes now.
  Reopen the picker for new files.
  **m** marks the exact patch reviewed. Desktop and terminal clients read the saved status on opening the diff.
  Cloud keeps marks local. Concurrent review edits merge by comment ID. Conflicting edits refresh the desktop and diff viewer. Use `/review` to check the latest saved comments before retrying a numbered edit.
- `/review` lists saved comments. Use `/review edit <number> <text>`, `/review remove <number>`
  or `/review clear` to change the batch. `/review send` attaches a copy to the next prompt.
  If the batch changed or has no previous preview, review the text and press Enter to continue
  to confirmation. Esc cancels. Later edits stay pending. The model
  receives the file, line range, quoted code and your comments alongside the prompt.
- `/agents` shows background agents, reports and questions. Select **watch** for a live transcript,
  use `/agents next` or `/agents prev` to switch, then Esc or `/back` to return. You can steer, follow up, answer questions, resume, stop or remove agents.
  `/attendant on|off` controls the local project. `/attendant activity` shows recent actions.
- `/new worktree [base]` creates an isolated thread. `/new branch <name>` creates a local branch.
  `/new checkout <branch>` switches the project folder. Use `/worktree status`, `/worktree sync rebase`,
  `/worktree merge pr` or `/worktree handoff [carry]` to manage changes.
- `/engine` switches between Pi and installed ACP engines. `/options` sets engine options for the
  next message and `/agents` shows ACP tasks and permission requests. `/protection` shows Pi sandbox
  status. Switching to `/protection bypass` lets tools run directly on the host.
- `/terminal` attaches to the local project's persistent desktop shell. Ctrl+] detaches while leaving
  the shell running. Use `/terminal pane` in fullscreen mode to keep the transcript visible above
  a text view of that shell. While attached, keystrokes go to the shell. `/terminal kill` asks for confirmation before ending it for all clients.
- `/theme` selects an accent. Supply up to three colors for the accent, inline code and muted text,
  for example `/theme blue green cyan`. Bind two keys with `/keys ctrl+b,d /diff` and press
  Ctrl+B then D within 1.5 seconds. `/keys editor` configures editor and list bindings. Local consoles also
  read compatible application shortcuts from Pi settings. Use `/keys reset` to restore console defaults.
- `/packages` manages local packages. Use `/packages check` to check for updates and
  `/packages install <source>` to choose a project or user install. Only install extensions you trust.
  Use `/llama download` to choose a model, or `/llama remove <id>` to remove one after confirmation.
- `/setup` opens local setup. `/login` uses the masked provider flow and `/logout` asks for confirmation.
  `/connect` browses connectors and `/mcp` manages configured servers. Use the desktop for connectors
  requiring private credentials or local programs. `/settings` exposes common session preferences.
  `/mcp` can change connector tool exposure or disconnect a connector after confirmation.
  `/import <path>` and `/export [path]` operate on the service computer. Paired machines have limited
  permissions. Provider setup, imports and service settings changes require the local machine.
- Extensions can request a sequence of named input, select, editor or confirmation prompts
  through the service’s `ui.custom({ fields: [...] })` form. Terminal component factories
  cannot run across the connection. `setEditorText` and `pasteToEditor` offer an **Extension draft**
  suggestion so the current draft stays intact.
- `/cards` reads generated tables and text. A button with a message stages a draft for review.
  Use `/open` for executable HTML, MCP Apps or other graphical controls. `/artifacts` opens the
  artifact menu. `/browser` and `/preview` use the desktop browser for snapshots, screenshots,
  navigation and element interactions when available.
- `/learn` opens a learning workspace or drafts a skill from the current thread. Use `/learn pending`
  to review drafts, edit with your external editor, run verification or approve a skill.
  `/learned` edits, reverifies, retires and restores installed skills.
- `/voice` prompts before recording up to a minute using ffmpeg. Enter finishes recording, Esc
  discards it. On Windows set `PI_KIT_CONSOLE_MIC` to the DirectShow microphone name.
  `/voice <audio file>` transcribes an existing file locally. Check `/voice status`.
  The transcript goes into the draft. `/rooms` manages conversations, questions and worker tasks.
  `/devices` lists mobile devices and offers boot, screenshots, touch, text, rotation and release.
  Availability depends on installed runtimes and machine permissions.
- Use `/cloud`, `/machine cloud:Studio` or the Cloud directory in `/machine` to resume an existing
  Cloud thread in the terminal. The linked desktop must remain running and signed in on the same team.
  Choose **New Cloud thread** or run `/new` on Cloud to select a project approved by the host.
  Its workbench permissions apply. Use the desktop for graphical work and
  operations outside the workbench API. Local and paired threads also work without a desktop.
- On a Cloud or linked local thread, `/transfer [computer]` previews a copy of the message history to another
  online Cloud computer on the linked team. Check the destination project, commit and omitted or
  shortened messages before confirming. Use `/transfer local` to copy back to the linked computer. The source remains in place. Local filesystem changes do not travel.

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
