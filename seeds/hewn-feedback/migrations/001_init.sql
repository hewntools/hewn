-- Drafts: written here, posted on GitHub's own page by the owner. opened_at: when that page was last opened for it;
-- issue: the number on hewntools/hewn it became, once matched (by title on a refresh, or by hand).
CREATE TABLE drafts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  opened_at   TEXT,
  issue       INTEGER
);
-- The owner's issues on hewntools/hewn, as GitHub last gave them and as the owner last saw them (seen_*: null until
-- they first do). saved: kept from save_issues (sample data, an agent), not read from GitHub yet, so no link.
CREATE TABLE issues (
  number         INTEGER PRIMARY KEY,
  title          TEXT NOT NULL,
  state          TEXT NOT NULL,
  state_reason   TEXT,
  labels         TEXT NOT NULL DEFAULT '[]',
  milestone      TEXT,
  comments       INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT,
  updated_at     TEXT,
  closed_at      TEXT,
  saved          INTEGER NOT NULL DEFAULT 0,
  comments_read  INTEGER NOT NULL DEFAULT 0,
  last_author    TEXT,
  last_at        TEXT,
  seen_state     TEXT,
  seen_title     TEXT,
  seen_labels    TEXT,
  seen_milestone TEXT,
  seen_comments  INTEGER,
  seen_at        TEXT
);
-- The last look at GitHub: one row.
CREATE TABLE sync (
  one         INTEGER PRIMARY KEY CHECK (one = 1),
  status      TEXT NOT NULL DEFAULT 'unknown',
  login       TEXT,
  checked_at  TEXT,
  error       TEXT,
  baseline_at TEXT
);
INSERT INTO sync (one) VALUES (1);
