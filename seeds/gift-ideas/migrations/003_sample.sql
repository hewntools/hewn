-- SPDX-License-Identifier: Apache-2.0
-- What the sample data wrote (ctx.sample, ABI 2.9): Remove sample data takes these rows away, and only these.
ALTER TABLE people ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gifts ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE occasions ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notes_log ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
