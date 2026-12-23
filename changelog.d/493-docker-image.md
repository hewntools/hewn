### New

- **Hewn in Docker.** A Docker image, `ghcr.io/hewntools/hewn`, for amd64 and arm64, and a compose file to copy. Hewn runs in it as a normal user with no capabilities, nothing in it runs as root once Hewn has started, its sandbox is on (on Ubuntu and Debian, with an AppArmor profile the image carries, loaded once), and its secrets key is handed in as a Docker secret that no volume holds. A container started without what it needs doesn't start, and says what's missing. When the key is lost, the page shows how to get back in without starting over. See [Hewn in Docker](docs/docker.md).
