CREATE TABLE photos (
  plant_id INTEGER PRIMARY KEY REFERENCES plants(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
