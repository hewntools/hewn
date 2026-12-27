### Fixes

- **Replacing a connection's secret says what happened.** While a site still waits for you, the new secret is saved and the sheet says so, instead of saying the service couldn't be reached. The sheet lists the sites only on a first set-up, where Save allows them. See [A connection's page](docs/connections.md#a-connections-page).
- **A refused secret is red in the Inbox, as on its page**, with what the service said. A replaced secret's toast and a held build's row name it as its page does ("GitHub secret"), and a proposed schedule is headed by its operation's words. See [Health](docs/connections.md#health).
- **An agent's destructive call shows all it sends.** Its sheet lists every field, a field sent empty as "empty", instead of hiding them or saying "no input". See [What agents can do](docs/agents.md#what-agents-can-do).
- **Connecting an agent to a hosted Hewn before its address is ready** says the address isn't ready yet, for every kind of agent, where the button did nothing before. See [Connecting agents](docs/agents.md).
