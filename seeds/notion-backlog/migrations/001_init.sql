-- One row: the Notion database the owner picked as a backlog (which property marks an item done, and which one shows
-- beside each item), its open items as Notion last gave them (Notion keeps the items; this is what the widget draws
-- from), the items ticked off here today, when Notion was last read, and what went wrong if it couldn't be.
CREATE TABLE backlog (
  one            INTEGER PRIMARY KEY CHECK (one = 1),
  database_id    TEXT,
  database_title TEXT,
  database_url   TEXT,
  title_property TEXT,
  done_property  TEXT,
  tag_property   TEXT,
  tag_type       TEXT,
  items          TEXT NOT NULL DEFAULT '[]',
  done           TEXT NOT NULL DEFAULT '[]',
  refreshed_at   TEXT,
  error          TEXT
);
INSERT INTO backlog (one) VALUES (1);
