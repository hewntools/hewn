### New

- **In Docker, the builder you pick is downloaded.** Pick Claude Code, Codex or OpenCode in Settings › AI: it's downloaded from its publisher into the `builders` volume and kept current, and its row shows the one command that signs it in. A download that fails says why, with Try again, and an update that fails leaves the builder as it was. A build that needs a builder still downloading or updating waits for it, and says which; a build for another builder goes ahead. See [Its builder](docs/docker.md#its-builder).
