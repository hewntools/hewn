### Fixes

- **Issue Tracker's sample data** follows three real public repositories (Hewn, workerd and the Model Context Protocol) instead of made-up ones, whose names someone else could own. Refresh fetches them like any follow. See [Issue Tracker](docs/connections.md#issue-tracker).
- **The Telegram connection** with the token of another bot than the one your chat is with now shows **expired** and says which token to paste, instead of **connected** with every send refused. See [Hewn's Telegram connection](docs/connections.md#hewns-telegram-connection).
- **A tool's call to one it can do without** (optional, ABI 2.9) now fails with a `code` of its own: `not_allowed` until the owner has allowed it, `not_installed` once it's gone. Tools test the code instead of the error's words. See [A tool it can do without](spec/tools.md#a-tool-it-can-do-without-since-29).
