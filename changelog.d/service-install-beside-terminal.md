### Fixes

- **`hewn service install` stops when Hewn already runs in a terminal.** The service would start a second Hewn on the same port, which can't start. It now says to stop the one in the terminal first, and `--force` installs anyway. See [Troubleshooting](docs/troubleshooting.md).
