ALTER TABLE books ADD COLUMN isbn TEXT;

CREATE TABLE covers (
  isbn       TEXT PRIMARY KEY,
  media_type TEXT,
  data       TEXT,
  fetched_at TEXT NOT NULL
);
