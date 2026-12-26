### New

- **Hewn in Docker.** A Docker image, `ghcr.io/hewntools/hewn`, for amd64 and arm64, and a compose file to copy. Hewn runs in it as a normal user with no capabilities, its sandbox on and Docker's filter on system calls kept, and the secrets key comes in as a Docker secret that no volume holds. A container started without what it needs doesn't start, and says what's missing. See [Hewn in Docker](docs/docker.md).
