### New

- **Hewn in Docker in two commands.** `curl -fsSL https://hewn.tools/docker.sh | sh` makes a `hewn` folder with the compose file of the image's release, its seccomp profile and the secrets key, and loads the AppArmor profile on Ubuntu and Debian. Then `cd hewn && docker compose up -d` starts Hewn. Run it again after an update: the key stays. [Hewn in Docker](docs/docker.md#setup)
