-- SPDX-License-Identifier: Apache-2.0
-- When GitHub was last read through (a refresh that went through), apart from checked_at, the last look of any kind.
ALTER TABLE sync ADD COLUMN read_at TEXT;
UPDATE sync SET read_at = checked_at WHERE status = 'ok';
