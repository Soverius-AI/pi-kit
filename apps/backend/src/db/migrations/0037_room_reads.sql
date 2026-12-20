-- Owner decisions belong to a room, independently of its lead session and reminders.
ALTER TABLE rooms ADD COLUMN approved_reads TEXT NOT NULL DEFAULT '[]';
