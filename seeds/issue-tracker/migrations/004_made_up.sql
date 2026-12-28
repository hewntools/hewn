-- SPDX-License-Identifier: Apache-2.0
-- An issue the sample data made up stays made up after a note or a priority keeps it (sample = 0): out of the daily brief.
ALTER TABLE issues ADD COLUMN made_up INTEGER NOT NULL DEFAULT 0;
UPDATE issues SET made_up = sample;
