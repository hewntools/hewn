### Fixes

- **Pages on the public address load after many reloads.** Every page load asks for dozens of files, and devices on one network share one address. A few reloads in a minute could hit the request limit and leave the page on the loader. The web client files now count apart, under a limit that fits more than a hundred loads a minute. See [What the public address exposes](docs/remote-access.md#what-the-public-address-exposes).
