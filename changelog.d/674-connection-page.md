### New

- **A link to the service.** A connection can name its service's site (`link`, ABI 2.9), and its page links to it under its name. The Official connections do. See [the manifest](spec/capability-model.md).

### Changes

- **A connection's page, laid out like an app's.** Its secret's row says when you set it, never its value, with **Replace…** to paste a new one, and its sites sit beside it under **Allowed to**. Settings save when you leave the box. A secret the service refuses shows **Refused** under the name, and the secret's row says who refused it. See [A connection's page](docs/connections.md#a-connections-page).
- **Refused, not expired.** A connection whose secret the service refuses says **Refused** on Connections and on its page. One that signs in still says **Expired** when its sign-in runs out. See [Health](docs/connections.md#health).
