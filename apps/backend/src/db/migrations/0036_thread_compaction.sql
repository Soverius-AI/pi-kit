-- NULL inherits the project's or model's configured token reserve.
ALTER TABLE threads ADD COLUMN compaction_percent INTEGER CHECK (compaction_percent BETWEEN 1 AND 99);
