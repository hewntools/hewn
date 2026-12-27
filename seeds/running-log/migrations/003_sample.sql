-- SPDX-License-Identifier: Apache-2.0
-- What the sample data wrote (ctx.sample, ABI 2.9): Remove sample data takes these runs away, and only these.
ALTER TABLE runs ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
