### Fixes

- **Replacing the secret of a connection says what happened.** While a site still waits for you, the new secret is saved and the sheet says so, instead of saying the service couldn't be reached. The sheet lists the sites only on a first set-up, where Save allows them. See [A connection's page](docs/connections.md#a-connections-page).
- **A refused secret is red in the Inbox, as on the page of the connection**, with what the service said. See [Health](docs/connections.md#health).
- **A secret has one name everywhere.** Its row, its box and the toast after Replace call it what the page of the connection does ("GitHub secret"). See [A connection's page](docs/connections.md#a-connections-page).
- **A proposed schedule is headed by what it runs**, in words ("Fetch tonight"). See [Schedules](docs/using-hewn.md#schedules).
- **An agent's destructive call shows all it sends.** The sheet lists every field, a field sent empty as "empty", instead of hiding them or saying "no input". See [What agents can do](docs/agents.md#what-agents-can-do).
- **Anything else on a hosted Hewn says the address isn't ready yet**, where its button did nothing. See [Connecting agents](docs/agents.md).
