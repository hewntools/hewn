-- saved: the kept list was saved here (sample data), not read from Todoist. zone: the time zone the owner's browser
-- sent, where today, overdue and a task's time are counted.
ALTER TABLE list ADD COLUMN saved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE list ADD COLUMN zone TEXT;
