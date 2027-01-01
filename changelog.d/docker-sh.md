### New

- **Hewn in Docker in two commands.** `curl -fsSL https://hewn.tools/docker.sh | sh`, then `cd hewn && docker compose up -d`. The first makes a `hewn` folder, and after an update you run it again inside that folder. See [Hewn in Docker](docs/docker.md#setup). The folder holds:
  - the compose file of the image's release, and its seccomp profile
  - the secrets key, made once and kept on each later run
  - on Ubuntu and Debian, the AppArmor profile, loaded with sudo
