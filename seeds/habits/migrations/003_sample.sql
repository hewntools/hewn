-- SPDX-License-Identifier: Apache-2.0
-- What the sample data wrote (ctx.sample, ABI 2.9): Remove sample data takes these habits away, and only these.
ALTER TABLE habits ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
