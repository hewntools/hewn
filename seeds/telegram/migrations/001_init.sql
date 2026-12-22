-- The owner's chat with the bot, learned from the first message they write to it. One row at most.
CREATE TABLE chat (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  chat_id    INTEGER NOT NULL,
  name       TEXT NOT NULL,
  bot        TEXT,
  learned_at TEXT NOT NULL
);
