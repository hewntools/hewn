### Fixes

- **Issue Tracker follows a pull request** like an issue: paste its link or `owner/name#12`. Before, following one failed with "is a pull request, not an issue". A merged pull request shows as **Merged**. The GitHub connection's `get_issue` reads pull requests too, and says which it read. See [Issue Tracker](docs/connections.md#issue-tracker).
- **A priority alone no longer puts an issue under "needs you"** in Issue Tracker. An issue is listed there when something changed since you looked, and your urgent and high ones come first.
