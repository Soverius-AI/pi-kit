-- Deleting a parent commits before the engine and child stores can be purged.
-- Do not allow another thread to reuse the same storage until cleanup succeeds.
CREATE TABLE thread_cleanup (
  thread_id TEXT PRIMARY KEY,
  engine TEXT NOT NULL CHECK (engine IN ('pi', 'freehand', 'acp'))
);

CREATE TRIGGER thread_cleanup_before_reuse
BEFORE INSERT ON threads
WHEN EXISTS (SELECT 1 FROM thread_cleanup WHERE thread_id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'Thread cleanup is still pending');
END;
