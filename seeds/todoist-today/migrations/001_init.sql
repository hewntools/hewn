-- One row: today's and overdue tasks as Todoist last gave them (Todoist keeps the tasks; this is what the widget draws
-- from), the tasks ticked off here today, when Todoist was last read, and what went wrong if it couldn't be.
CREATE TABLE list (
  one          INTEGER PRIMARY KEY CHECK (one = 1),
  tasks        TEXT NOT NULL DEFAULT '[]',
  done         TEXT NOT NULL DEFAULT '[]',
  refreshed_at TEXT,
  error        TEXT
);
INSERT INTO list (one) VALUES (1);
