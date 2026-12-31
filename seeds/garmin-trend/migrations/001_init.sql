-- One row a day, as Garmin last gave it through the Garmin connection: the night that ended that morning, the day's
-- steps, overnight HRV, how much the Body Battery charged and drained, and that day's activities added up. Garmin
-- keeps the data; this is what the screen, the widget and the trend are drawn from.
CREATE TABLE days (
  date         TEXT PRIMARY KEY,
  sleep_s      REAL,
  deep_s       REAL,
  light_s      REAL,
  rem_s        REAL,
  awake_s      REAL,
  sleep_score  REAL,
  sleep_stress REAL,
  steps        REAL,
  step_goal    REAL,
  hrv_ms       REAL,
  hrv_week_ms  REAL,
  hrv_status   TEXT,
  bb_charged   REAL,
  bb_drained   REAL,
  active_s     REAL NOT NULL DEFAULT 0,
  activities   INTEGER NOT NULL DEFAULT 0,
  distance_m   REAL NOT NULL DEFAULT 0,
  kinds        TEXT NOT NULL DEFAULT '{}'
);
-- When Garmin was last read, and why not when it couldn't be.
CREATE TABLE fetches (
  one          INTEGER PRIMARY KEY CHECK (one = 1),
  refreshed_at TEXT,
  error        TEXT
);
INSERT INTO fetches (one) VALUES (1);
