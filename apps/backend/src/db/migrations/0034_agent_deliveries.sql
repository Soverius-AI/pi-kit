-- What a background agent tells its parent's Pi session (a report, a question, the receipt of the user's answer, the end of a run),
-- kept from the moment it is due until Pi took it or it stopped being news. (agent_id, ref) is the message's attribution id: a message
-- is due once, and the settled row keeps a handler that runs again (a restart, a retry) from sending it twice.
CREATE TABLE agent_deliveries (
  agent_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  message_json TEXT NOT NULL,
  -- What must still hold when the message goes out; NULL is always news.
  guard_json TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  PRIMARY KEY (agent_id, ref)
);

CREATE INDEX agent_deliveries_pending ON agent_deliveries (thread_id) WHERE settled_at IS NULL;

-- A committed deletion drops what its agents still had to say, in the same transaction.
CREATE TRIGGER drop_agent_deliveries AFTER DELETE ON threads
BEGIN
  DELETE FROM agent_deliveries WHERE thread_id = OLD.id;
END;
