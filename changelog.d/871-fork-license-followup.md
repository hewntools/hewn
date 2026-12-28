### Fixes

- **A fork keeps the license from a BSD or ISC `LICENSE` file.** When the manifest of the original names no license, a BSD 2-Clause, BSD 3-Clause or ISC `LICENSE` is read as that license, as MIT and Apache 2.0 already were. A fork whose original can't be read keeps its own `LICENSE`, so the notice of the original author stays. See [License](docs/sharing.md#license).
