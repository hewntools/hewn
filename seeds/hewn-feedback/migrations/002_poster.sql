-- SPDX-License-Identifier: Apache-2.0
-- Who Post makes the issue as, from Hewn (the GitHub secret (Post)), as the last refresh or post
-- found: null when Post opens GitHub's New issue page instead.
ALTER TABLE sync ADD COLUMN poster TEXT;
