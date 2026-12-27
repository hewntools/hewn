### New

- **Post from Hewn Feedback.** Sign in for the GitHub connection's optional **Secret for posting**, and **Post** posts your issue on hewntools/hewn from Hewn, once you confirm it on a sheet in Hewn. Without it, **Post on GitHub** works as before. See [Hewn Feedback](docs/connections.md#hewn-feedback).
- **hitl operations (ABI 2.9).** An operation that acts in your name outside Hewn runs at once only when you start it. Any other call waits for you each time: an agent's, a schedule's, or a page's, which you confirm on a sheet in Hewn over the page. See [agents](docs/agents.md#what-agents-can-do) and [spec/tools.md](spec/tools.md).

### Changes

- **The GitHub connection asks to reach github.com.** Signing in for posting goes through GitHub's sign-in page on github.com. A connection's sites can't be optional yet, so everyone with the GitHub connection is asked to allow it when the connection updates, whether they post from Hewn or not. The pasted secret still only reads. See [Hewn's GitHub connection](docs/connections.md#hewns-github-connection).
