-- Extra transcript rows associated with an imported Pi entry stay in the app, outside model context.
CREATE TABLE thread_engine_display (
  thread_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  messages_json TEXT NOT NULL,
  PRIMARY KEY(thread_id, entry_id)
);
