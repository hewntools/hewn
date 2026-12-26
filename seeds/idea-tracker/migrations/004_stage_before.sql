-- The stage an idea was in before it was parked or killed, so it can move back there. Null for an idea on its way,
-- and for one parked or killed before this column existed.
ALTER TABLE ideas ADD COLUMN stage_before TEXT;
