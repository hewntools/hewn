### Safety and limits

- **A changed address needs Allow again.** A setting that names another site than the one you allowed, such as a Ghost site address, now needs Allow for the new site, and the connection can't reach it until then. Until now, the Allow for the old site covered the new one, so the connection's secret went to the new site without approval. The same site with another path needs no Allow. A site from a setting with no address yet has no Allow until the address is set. See [A connection's page](docs/connections.md#a-connections-page).
