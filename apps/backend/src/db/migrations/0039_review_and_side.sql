CREATE TABLE review_marks (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  patch TEXT NOT NULL, PRIMARY KEY(thread_id,patch)
);
CREATE TABLE side_threads (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  id TEXT NOT NULL, turns TEXT NOT NULL, updated INTEGER NOT NULL,
  PRIMARY KEY(thread_id,id)
);
