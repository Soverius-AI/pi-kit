# ADR-0003: pi session files are the source of truth; SQLite holds UI metadata

Status: Accepted
Date: 2026-10-15

> Runtime storage update: [ADR-0037](0037-async-sqlite.md) supersedes the driver and database-encryption details below. The async backend uses AppThreat SQLite, creates private plaintext databases and refuses encrypted profiles without modifying their originals. Credential storage remains separate.

## Context

pi persists every session as a JSONL tree under `~/.pi/agent/sessions/--<cwd>--/<ts>_<id>.jsonl`
(entries with `id`/`parentId`; types such as `message`, `model_change`, `compaction`,
`branch_summary`, `custom`, `label`, `session_info`). `SessionManager` lists, opens, forks,
branches and navigates them, and the `pi` CLI reads the same files. Duplicating that content into
an app schema would create two sources of truth and break CLI interop.

## Decision

- pi's session files are canonical for conversation content, branches, compaction, labels and
  model changes. SQLite also caches conversation events for replay.
- SQLite (`better-sqlite3-multiple-ciphers`, `pi-kit.sqlite` under the backend data folder, configured by `PI_KIT_DATA_DIR`; desktop launches use Electron `userData`, while server installs supply their own data folder) holds:
  - `threads`: id (== pi session id), session_path, cwd, title, pinned, archived,
    last_opened_at, updated_at.
  - `thread_events`: AG-UI replay log.
  - `runs`: active-run lock rows.
  - `settings`: UI preferences (theme, layout, last workspace).
  - `workspaces`: known cwds.
- Thread listing is served from `threads`; a background job reconciles it with
  `SessionManager.listAll()` so sessions created by the CLI appear in the app.
- The app does not lock session files. Reconciliation detects external changes by mtime, and
  connecting to an idle thread rebuilds stale replay history from the session file.
- Deleting a thread in the app deletes its JSONL, via trash when available, as pi does.

### External sessions

Migration `0024_thread_harness.sql` preserves pi rows and enforces two forms of ownership.
A pi row has a unique session path. An ACP row has a null path and an agent ID. The host
binds the private agent session ID once, independently of the public thread ID.
File reconciliation skips ACP rows. Their AG-UI log is the durable local transcript.
Deleting one removes its local history and closes its process. The CLI controls retention
of its own session.

## Consequences

- Export uses pi's HTML exporter. `/share` and `/bug` are disabled commands.
- Schema migrations cover only the metadata tables; pi migrates its own format on load.
- While the app holds a thread open, concurrent CLI writes are detected, not prevented.
