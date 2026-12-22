### Changes

- **Hewn in Docker keeps a filter on system calls.** The compose file no longer turns Docker's seccomp filter off: it names `seccomp.json`, Docker's own default profile with only the calls Hewn's sandbox needs allowed. Fetch it beside the compose file from the image, once and again at each upgrade. See [Hewn in Docker](docs/docker.md#start-it).
