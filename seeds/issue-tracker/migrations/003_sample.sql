-- SPDX-License-Identifier: Apache-2.0
-- What the sample data wrote (ctx.sample, ABI 2.9): Remove sample data takes these follows, issues and login away, and only these.
ALTER TABLE follows ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE issues ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
