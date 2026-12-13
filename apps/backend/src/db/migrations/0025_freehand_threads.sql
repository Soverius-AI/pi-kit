-- Preserve the original column order and indexes. Only native Pi owns a JSONL file.
CREATE TABLE threads_next (
  id                  TEXT PRIMARY KEY,
  session_path        TEXT,
  cwd                 TEXT NOT NULL,
  title               TEXT,
  preview             TEXT,
  pinned              INTEGER NOT NULL DEFAULT 0,
  archived            INTEGER NOT NULL DEFAULT 0,
  origin              TEXT NOT NULL DEFAULT 'app' CHECK (origin IN ('app', 'cli')),
  parent_session_path TEXT,
  message_count       INTEGER NOT NULL DEFAULT 0,
  created_at          INTEGER NOT NULL,
  last_opened_at      INTEGER,
  updated_at          INTEGER NOT NULL,
  log_mtime           INTEGER,
  fork_count          INTEGER NOT NULL DEFAULT 0,
  fork_count_at       INTEGER,
  leaf_id             TEXT,
  leaf_mtime          INTEGER,
  seen_at             INTEGER,
  context_pct         INTEGER,
  context_at          INTEGER,
  worktree_path       TEXT,
  branch              TEXT,
  project_cwd         TEXT,
  base_branch         TEXT,
  base_commit         TEXT,
  base_source         TEXT CHECK (base_source IN ('start', 'estimated', 'none')),
  last_line           TEXT,
  last_line_at        INTEGER,
  acp_agent_id        TEXT,
  acp_session_id      TEXT,
  freehand            INTEGER NOT NULL DEFAULT 0 CHECK (freehand IN (0,1)),
  freehand_model      TEXT CHECK (freehand_model IS NULL OR length(freehand_model) > 0),
  CHECK (
    (freehand = 1 AND session_path IS NULL AND acp_agent_id IS NULL AND acp_session_id IS NULL)
    OR (freehand = 0 AND freehand_model IS NULL AND session_path IS NOT NULL AND acp_agent_id IS NULL AND acp_session_id IS NULL)
    OR (freehand = 0 AND freehand_model IS NULL AND session_path IS NULL AND acp_agent_id IS NOT NULL AND length(acp_agent_id) > 0
        AND (acp_session_id IS NULL OR length(acp_session_id) > 0))
  )
);

INSERT INTO threads_next SELECT threads.*, 0, NULL FROM threads;
DROP TABLE threads;
ALTER TABLE threads_next RENAME TO threads;
CREATE INDEX threads_cwd ON threads (cwd);
CREATE UNIQUE INDEX threads_session_path ON threads (session_path);
CREATE INDEX threads_worktree ON threads (worktree_path) WHERE worktree_path IS NOT NULL;
CREATE UNIQUE INDEX threads_acp_session ON threads (acp_agent_id, acp_session_id);
