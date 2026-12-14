ALTER TABLE threads ADD COLUMN freehand_extended INTEGER NOT NULL DEFAULT 0
  CHECK (freehand_extended = 0 OR (freehand_extended = 1 AND freehand = 1));
