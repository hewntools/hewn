### Fixes

- **Docker: a host that turns user namespaces off.** When the sandbox can't run because this machine's kernel allows no user namespaces, or keeps them to root, the message at start says so and gives the setting that allows them, to set on the host. See [Docker](docs/docker.md#when-it-doesnt-start).
