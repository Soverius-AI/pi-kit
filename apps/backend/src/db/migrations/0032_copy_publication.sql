-- A fork, clone or import is written to a staging folder no scan lists, claimed with its display rows, then published
-- where pi would have written it. A row is a claimed copy that is not yet published, or whose staged name remains.
CREATE TABLE copy_publications (
  thread_id TEXT PRIMARY KEY,
  staged_path TEXT NOT NULL,
  -- NULL means the claim failed. Discard only the staging file and never publish it.
  session_path TEXT
);

CREATE TRIGGER cancel_copy_publication AFTER DELETE ON threads
BEGIN
  UPDATE copy_publications SET session_path = NULL WHERE thread_id = OLD.id;
END;
