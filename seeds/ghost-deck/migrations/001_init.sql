-- SPDX-License-Identifier: Apache-2.0
-- One row: what Ghost last gave (Ghost keeps the posts; this is what the page and the widget draw from): the drafts,
-- newest change first, the scheduled posts, soonest first, and the last one out. When Ghost was last read, what went
-- wrong if it couldn't be, whether the posts were saved here (the listing's pictures) and the owner's time zone.
CREATE TABLE deck (
  one             INTEGER PRIMARY KEY CHECK (one = 1),
  drafts          TEXT NOT NULL DEFAULT '[]',
  drafts_total    INTEGER NOT NULL DEFAULT 0,
  scheduled       TEXT NOT NULL DEFAULT '[]',
  scheduled_total INTEGER NOT NULL DEFAULT 0,
  last_post       TEXT,
  refreshed_at    TEXT,
  error           TEXT,
  saved           INTEGER NOT NULL DEFAULT 0,
  zone            TEXT
);
INSERT INTO deck (one) VALUES (1);
