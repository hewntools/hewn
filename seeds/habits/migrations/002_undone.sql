-- SPDX-License-Identifier: Apache-2.0
-- A check-in taken back stays, marked undone: checking in again puts it back (undo_check_in@2 is a write).
ALTER TABLE check_ins ADD COLUMN undone INTEGER NOT NULL DEFAULT 0;
