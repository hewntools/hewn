### New

- **A tunnel in Hewn's compose file.** For agents in the cloud, Hewn in Docker can be reached through a named Cloudflare tunnel, with no reverse proxy and no open port. It's off until you turn it on with `COMPOSE_PROFILES=tunnel` in `.env` and put its token in `tunnel.token`, beside the compose file. Turned on without the token, `docker compose up` reports the missing `tunnel.token`, and Hewn runs on. See [A Cloudflare tunnel](docs/docker.md#a-cloudflare-tunnel).
