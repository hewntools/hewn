### Changes

- A connection's page shows Settings right below Allowed to, where the site's address is set.

### Safety and limits

- **A changed address needs Allow again.** When you save a setting that names another site than the one you allowed, such as a Ghost site address, the new site now needs Allow, and the connection can't reach it until then. Until now, the Allow for the old site covered the new one, so the connection's secret went to the new site with no question. The same site with another path needs no Allow. See [A connection's page](docs/connections.md#a-connections-page).
