### New

- **A tunnel in the compose file.** For agents in the cloud, Hewn in Docker can be reached through a named Cloudflare tunnel, with no reverse proxy and no open port. It's off until you turn it on with `COMPOSE_PROFILES=tunnel` in `.env` and put Cloudflare's tunnel token in `tunnel.token`, beside the compose file. Turned on without it, `docker compose up` reports the missing `tunnel.token`, and Hewn runs on. See [A Cloudflare tunnel](docs/docker.md#a-cloudflare-tunnel).
