-- The owner's chat with the bot, bound by the first private message that carries the pairing code. One row at most.
CREATE TABLE chat (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  chat_id    INTEGER NOT NULL,
  name       TEXT NOT NULL,
  bot        TEXT,
  learned_at TEXT NOT NULL
);
-- The one-time pairing code, while no chat is bound. One row at most; gone once a chat is bound.
CREATE TABLE pairing (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  code    TEXT NOT NULL,
  made_at TEXT NOT NULL
);
