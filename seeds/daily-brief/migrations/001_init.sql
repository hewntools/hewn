-- Lines the owner turned on or off, by the tool that gives them and the line's id there. A line not here is on.
CREATE TABLE line_settings (
  tool       TEXT NOT NULL,
  line       TEXT NOT NULL,
  is_on      INTEGER NOT NULL,
  changed_at TEXT NOT NULL,
  PRIMARY KEY (tool, line)
);
-- Every brief it sent, or tried to: what it said, where it went, and why it didn't when it didn't.
CREATE TABLE sent (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  text       TEXT NOT NULL,
  lines      INTEGER NOT NULL,
  by         TEXT NOT NULL,
  to_name    TEXT,
  message_id INTEGER,
  error      TEXT
);
