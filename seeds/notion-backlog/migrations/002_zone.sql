-- The time zone the owner's browser sent, where today (for what was done today) is counted.
ALTER TABLE backlog ADD COLUMN zone TEXT;
