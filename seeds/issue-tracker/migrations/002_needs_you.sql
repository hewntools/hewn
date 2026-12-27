-- Needs you (#681): someone mentioned the owner, or replied after the owner's last comment. Read from an issue's
-- comments through the GitHub connection, only when its comment count changed since they were last read.
ALTER TABLE issues ADD COLUMN pull_request INTEGER NOT NULL DEFAULT 0;
-- The comment count when the comments were last read: null until they first are.
ALTER TABLE issues ADD COLUMN talk_read INTEGER;
-- Why it needs the owner ("Mira mentioned you", "Replied after you"), and when that comment came; null when it doesn't.
ALTER TABLE issues ADD COLUMN needs_why TEXT;
ALTER TABLE issues ADD COLUMN needs_at TEXT;
-- When the owner took it off Needs you by hand: only a mention or a reply after this brings it back.
ALTER TABLE issues ADD COLUMN cleared_at TEXT;
-- The owner's GitHub login, from the connection's get_account (or given with save_issues).
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
