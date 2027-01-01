-- The active path lives in thread_events. Inactive paths must outlive replay compaction.
CREATE TABLE thread_paths (
  thread_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  messages_json TEXT NOT NULL,
  PRIMARY KEY(thread_id, position)
);

-- Fingerprints of the original Pi entries and selected transcript at handoff.
ALTER TABLE threads ADD COLUMN parked_pi_anchor TEXT;

-- Model and effort of the last prompt, for a branch that starts without a live session to copy them from.
ALTER TABLE threads ADD COLUMN acp_settings TEXT;
