-- A path alone is insufficient. New Pi drafts have a path before the SDK writes a file,
-- and a parked fork can have a file before its replay log has ever been populated.
ALTER TABLE threads ADD COLUMN pi_file_written INTEGER NOT NULL DEFAULT 0;
UPDATE threads SET pi_file_written = 1
WHERE origin = 'cli' OR leaf_mtime IS NOT NULL OR fork_count_at IS NOT NULL OR pi_history_count > 0
   OR (session_path IS NOT NULL AND (message_count > 0 OR log_mtime IS NOT NULL));

CREATE TRIGGER thread_pi_file_written
AFTER UPDATE OF session_path, message_count, log_mtime, leaf_mtime, fork_count_at ON threads
WHEN NEW.pi_file_written = 0 AND NEW.session_path IS NOT NULL
  AND (NEW.message_count > 0 OR NEW.log_mtime IS NOT NULL OR NEW.leaf_mtime IS NOT NULL OR NEW.fork_count_at IS NOT NULL)
BEGIN
  UPDATE threads SET pi_file_written = 1 WHERE id = NEW.id;
END;

-- Only older installations or previously staged imports can have a published file
-- without a journal row. Normal local-only threads never need to load Pi on deletion.
ALTER TABLE threads ADD COLUMN pi_import_possible INTEGER NOT NULL DEFAULT 0;
UPDATE threads SET pi_import_possible = 1 WHERE session_path IS NULL;
CREATE TRIGGER thread_import_staged AFTER INSERT ON pending_pi_imports
BEGIN
  UPDATE threads SET pi_import_possible = 1 WHERE id = NEW.thread_id;
END;

-- An unavailable project folder may hide an unjournalled first import. Retain
-- digests for verification on rediscovery, never a copy of the deleted text.
CREATE TABLE deferred_pi_imports (
  thread_id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  proof TEXT NOT NULL
);
CREATE TRIGGER forget_old_pi_import AFTER INSERT ON threads
BEGIN
  DELETE FROM deferred_pi_imports WHERE thread_id = NEW.id;
END;
