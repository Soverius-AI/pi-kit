-- A restart may finish deletion, but must never repeat a destructive worktree request.
ALTER TABLE threads ADD COLUMN deleting TEXT CHECK (deleting IN ('delete', 'missing'));

-- A first Pi import can reach disk before the engine change commits. Keep both
-- expected hashes across a retry that extends an earlier published prefix.
CREATE TABLE pending_pi_imports (
  thread_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  path TEXT NOT NULL,
  digest TEXT NOT NULL,
  previous_digest TEXT
);
