### Fixes

- **What a sheet says is what happens.** Replacing a connection's secret while a site still waits saves it and says so, instead of saying the service couldn't be reached. A refused secret is **Refused**, in red, in the Inbox as on its page. A replaced secret's toast and a held build's row name the secret in words, and a proposed schedule is headed by its operation's words. See [A connection's page](docs/connections.md#a-connections-page).
- **An agent's destructive call shows all it sends.** Its sheet lists every field, a field sent empty as "empty", instead of hiding them or saying "no input". See [What agents can do](docs/agents.md#what-agents-can-do).
- **Connecting an agent to a hosted Hewn before its address is ready** says the address isn't ready yet, for every kind of agent, instead of an empty sheet.
