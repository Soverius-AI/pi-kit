-- Model and effort of the last prompt, for a branch that starts without a live session to copy them from.
ALTER TABLE threads ADD COLUMN acp_settings TEXT;
