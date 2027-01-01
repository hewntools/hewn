### Changes

- When the health check of a connection fails, a `\n` in its detail now starts a new line on the page of the connection and on Connections. The Telegram connection uses it to put its pairing steps and what the code does on lines of their own. See [Apps](spec/apps.md#connections-since-21).

### Fixes

- On a phone, a long prompt in the drawn terminal of Get started wraps under the first letter of the prompt, not under the `>`.
