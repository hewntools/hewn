CREATE TABLE progress (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  path TEXT,
  screen TEXT NOT NULL,
  done TEXT NOT NULL DEFAULT '[]',
  skipped TEXT NOT NULL DEFAULT '[]',
  style TEXT,
  updated_at TEXT NOT NULL
);
