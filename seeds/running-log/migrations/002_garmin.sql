-- SPDX-License-Identifier: Apache-2.0
-- Runs from Garmin. garmin_id: the Garmin activity a run came from, or was matched to (one typed by hand on the same
-- day and about as long). garmin_skipped: Garmin activities whose run was deleted, so an import doesn't bring them back.
-- garmin_state: when runs were last brought in, and the last day that import asked Garmin for.
ALTER TABLE runs ADD COLUMN garmin_id INTEGER;
CREATE UNIQUE INDEX runs_garmin_id ON runs (garmin_id);
CREATE TABLE garmin_skipped (garmin_id INTEGER PRIMARY KEY);
CREATE TABLE garmin_state (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  last_import_at TEXT,
  last_end       TEXT
);
INSERT INTO garmin_state (id) VALUES (1);
