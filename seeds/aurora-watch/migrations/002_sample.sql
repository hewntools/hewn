-- SPDX-License-Identifier: Apache-2.0
-- What the sample data wrote (ctx.sample, ABI 2.9): Remove sample data takes this place and these nights away, and only these.
ALTER TABLE place ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE forecasts ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
