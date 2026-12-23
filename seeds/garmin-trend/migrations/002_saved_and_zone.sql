-- saved: the kept days were saved here (sample data), not read from Garmin. zone: the time zone the owner's browser
-- sent, where today (the end of the four weeks) is counted.
ALTER TABLE fetches ADD COLUMN saved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fetches ADD COLUMN zone TEXT;
