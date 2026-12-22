### New

- **Hewn in Docker.** A Docker image, `ghcr.io/hewntools/hewn`, for amd64 and arm64, and a compose file to copy. Hewn runs in it as a normal user with no capabilities, its sandbox on, and its secrets key handed in as a Docker secret that no volume holds. A container started without what it needs doesn't start, and says what's missing. See [Hewn in Docker](docs/docker.md).

### Safety and limits

- **A secrets key that isn't the home's doesn't start.** A key handed in that opens none of the home's stored secrets, or isn't the one the home started with, is refused, where its secrets would have counted as not set without a word. `hewn secrets-key new --yes` makes it the home's new key. See [Your data](docs/data.md#the-secrets-key).
