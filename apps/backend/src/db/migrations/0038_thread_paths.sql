-- The active path lives in thread_events. Inactive paths must outlive replay compaction.
CREATE TABLE thread_paths (
  thread_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  messages_json TEXT NOT NULL,
  PRIMARY KEY(thread_id, position)
);
