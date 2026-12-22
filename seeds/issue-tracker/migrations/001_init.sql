-- What the owner follows: a whole repository (number 0) or one issue.
CREATE TABLE follows (
  repo         TEXT NOT NULL,
  number       INTEGER NOT NULL DEFAULT 0,
  added_at     TEXT NOT NULL,
  refreshed_at TEXT,
  error        TEXT,
  PRIMARY KEY (repo, number)
);
-- Each issue as GitHub last gave it, and as the owner last saw it (seen_*: null until they first do).
CREATE TABLE issues (
  key           INTEGER PRIMARY KEY AUTOINCREMENT,
  repo          TEXT NOT NULL,
  number        INTEGER NOT NULL,
  title         TEXT NOT NULL,
  state         TEXT NOT NULL,
  state_reason  TEXT,
  author        TEXT,
  labels        TEXT NOT NULL DEFAULT '[]',
  milestone     TEXT,
  comments      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT,
  updated_at    TEXT,
  closed_at     TEXT,
  url           TEXT,
  fetched_at    TEXT NOT NULL,
  seen_state    TEXT,
  seen_title    TEXT,
  seen_labels   TEXT,
  seen_comments INTEGER,
  seen_at       TEXT,
  UNIQUE (repo, number)
);
-- The owner's own: a priority and a note per issue. GitHub never sees them; a refresh never touches them.
CREATE TABLE notes (
  repo       TEXT NOT NULL,
  number     INTEGER NOT NULL,
  priority   TEXT,
  note       TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repo, number)
);
