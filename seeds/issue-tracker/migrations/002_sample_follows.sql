-- A follow that sample data made (1): its issues are made up, so a refresh never asks GitHub for it. Following the
-- repository yourself makes it a real follow (0).
ALTER TABLE follows ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
