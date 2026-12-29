### Fixes

- **Pages on the public address load after many reloads.** Every page load asks for dozens of files, and through a tunnel or a proxy all your devices share one address. A few reloads in a minute could hit the request limit and leave the page on the loader. The web client files now count apart, under a limit that fits more than a hundred loads a minute. Behind a reverse proxy of your own, set a [Proxy secret](docs/remote-access.md#only-through-your-proxy-hewn_proxy_secret) to count each device on its own.
