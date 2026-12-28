-- SPDX-License-Identifier: Apache-2.0
-- Whether the sample data wrote the backlog kept (ctx.sample, ABI 2.9): Remove sample data takes it away, and only it.
ALTER TABLE backlog ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
