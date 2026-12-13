-- Keep the original Pi tree while the active engine owns a different session.
ALTER TABLE threads ADD COLUMN parked_session_path TEXT;
ALTER TABLE threads ADD COLUMN pi_history_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE threads ADD COLUMN engine_revision INTEGER NOT NULL DEFAULT 0;
