-- SPDX-License-Identifier: Apache-2.0
-- Whether the posts kept came from the sample data (Remove sample data takes them away), and where Ghost Admin is for
-- the site, as the Ghost connection last said.
ALTER TABLE deck ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE deck ADD COLUMN admin_url TEXT;
